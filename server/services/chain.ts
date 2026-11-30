// Reads confirmed contract events through the shared monitor and submits server-only transactions.
import { readFileSync } from "node:fs";
import { Interface, JsonRpcProvider, getAddress, type InterfaceAbi } from "ethers";
import {
	createPublicClient,
	createWalletClient,
	formatEther,
	http,
	nonceManager,
	type Abi,
	type Address,
	type PublicClient,
	type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { config } from "../config.ts";
import { BlockchainMonitor, type MonitorEvent, type ReorgDetails, type ReorgPolicy } from "../blockchain-manager/index.ts";
import { MongoCheckpointStore, checkpointNamespace } from "../adapters/checkpoints.ts";

type ContractDeployment = { address: Address; abi: Abi; chainId: number };

// Writes read this again, but refuse deployment changes until the server reconnects.
export function readDeployment(): ContractDeployment {
	const d = JSON.parse(readFileSync(config.deploymentFile, "utf8")) as ContractDeployment;
	if (!Number.isSafeInteger(d.chainId) || d.chainId < 1 || !d.address || !Array.isArray(d.abi)) {
		throw new TypeError("Deployment must supply a positive chain ID, contract address, and ABI.");
	}
	return { address: getAddress(d.address) as Address, abi: d.abi, chainId: d.chainId };
}

export function errorMessage(error: unknown): string {
	if (error && typeof error === "object" && "shortMessage" in error && typeof error.shortMessage === "string") {
		return error.shortMessage;
	}
	return error instanceof Error ? error.message : String(error);
}

// Public chains sometimes replace their newest blocks. Without a policy the monitor stops until
// someone rewinds its checkpoint by hand (this froze the Sepolia deployment for 8 hours). Rewind a
// safe margin and replay instead: events are recorded by id and the handlers are idempotent, so
// events that were already applied change nothing the second time.
export const REORG_REWIND_BLOCKS = 64;
export function reorgRewind(details: ReorgDetails, startBlock: number): ReorgPolicy {
	return { rewindTo: Math.max(startBlock - 1, details.checkpoint.blockNumber - REORG_REWIND_BLOCKS) };
}

export class ChainWriteUnconfirmedError extends Error {
	constructor(functionName: string, cause: unknown) {
		super(`${functionName} has an unconfirmed outcome: ${errorMessage(cause)}`, { cause });
	}
}

// Chain-time deadlines (unix seconds) from OffBalance.getDeadlines; 0 until that phase starts.
export type Deadlines = { pendingDeadline: bigint; commitDeadline: bigint; revealDeadline: bigint; deliveryDeadline: bigint };
export type PhaseSnapshot = Deadlines & { status: number };

export type ChainEvent = { id?: string; name: string; args: Record<string, unknown>; blockNumber: bigint };

/** Preserve ABI parameter names and bigint values when crossing into the database event handler. */
export function chainEvent(event: MonitorEvent, abi: Interface): ChainEvent {
	const fragment = abi.getEvent(event.signature);
	if (!fragment) throw new Error(`Event ABI missing for ${event.signature}.`);
	const args: Record<string, unknown> = {};
	for (const [index, input] of fragment.inputs.entries()) {
		args[input.name || String(index)] = event.args[index] as unknown;
	}
	return { id: event.id, name: event.name, args, blockNumber: BigInt(event.blockNumber) };
}

export class Chain {
	private readonly publicClient: PublicClient;
	// Optional dashboard data should return promptly if the RPC is down.
	private readonly escrowClient = createPublicClient({ transport: http(config.rpcUrl, { timeout: 3_000, retryCount: 0 }) });
	private readonly walletClient: WalletClient | null;
	private readonly provider: JsonRpcProvider;
	private readonly deployment: ContractDeployment;
	private readonly monitor: BlockchainMonitor;
	private handle: ((event: ChainEvent) => Promise<void>) | null = null;
	private stopped = false;

	private constructor(publicClient: PublicClient, walletClient: WalletClient | null,
		provider: JsonRpcProvider, deployment: ContractDeployment) {
		this.publicClient = publicClient;
		this.walletClient = walletClient;
		this.provider = provider;
		this.deployment = deployment;
		const abi = new Interface(deployment.abi as InterfaceAbi);
		this.monitor = new BlockchainMonitor({
			provider, address: deployment.address, abi: deployment.abi as InterfaceAbi, chainId: deployment.chainId,
			checkpointStore: new MongoCheckpointStore(checkpointNamespace(deployment.chainId, deployment.address)),
			startBlock: config.chainStartBlock,
			confirmations: config.chainConfirmations ?? ([1337, 31337].includes(deployment.chainId) ? 0 : 6),
			pollIntervalMs: config.chainPollMs,
			onEvent: async event => {
				if (!this.handle) throw new Error("A chain event handler is required before polling.");
				await this.handle(chainEvent(event, abi));
			},
			onError: error => { console.error("Chain poll failed:", errorMessage(error)); },
			onReorg: details => {
				const policy = reorgRewind(details, config.chainStartBlock);
				console.warn(`Chain reorg: block ${details.checkpoint.blockNumber} was replaced; replaying from block ${policy.rewindTo + 1}.`);
				return policy;
			},
		});
	}

	// null when disabled or (unless CHAIN=on) unreachable; database-only operation remains available.
	static async connect(): Promise<Chain | null> {
		if (!config.chainEnabled) return null;
		let provider: JsonRpcProvider | undefined;
		try {
			const deployment = readDeployment();
			const publicClient = createPublicClient({ transport: http(config.rpcUrl) });
			const actual = await publicClient.getChainId();
			if (actual !== deployment.chainId) {
				throw new Error(`node is chain ${actual}, deployment is for ${deployment.chainId}`);
			}
			const code = await publicClient.getCode({ address: deployment.address });
			if (!code || code === "0x") throw new Error(`no contract at ${deployment.address}`);
			const walletClient = config.serverPrivateKey ? createWalletClient({
				// the orchestrator, matcher and receipt checks send concurrently from this one key
				account: privateKeyToAccount(config.serverPrivateKey, { nonceManager }), transport: http(config.rpcUrl),
			}) : null;
			if (!walletClient) {
				console.warn("SERVER_PRIVATE_KEY not set: chain events are enabled; server transactions will fail.");
			}
			provider = new JsonRpcProvider(config.rpcUrl, deployment.chainId, { staticNetwork: true });
			const chain = new Chain(publicClient, walletClient, provider, deployment);
			console.log(`Chain: OffBalance ${deployment.address} via ${config.rpcUrl}`);
			return chain;
		} catch (error) {
			provider?.destroy();
			if (config.chainRequired) throw new Error(`CHAIN=on but the chain is unavailable: ${errorMessage(error)}`, { cause: error });
			console.warn(`Chain unavailable (${errorMessage(error)}); running database-only. Set CHAIN=off to silence this.`);
			return null;
		}
	}

	get canWrite(): boolean {
		return !this.stopped && this.walletClient !== null;
	}

	private async write(functionName: string, args: unknown[], retainUnconfirmed = false): Promise<void> {
		if (this.stopped) throw new Error("Chain connection has stopped.");
		const wallet = this.walletClient;
		const account = wallet?.account;
		if (!wallet || !account) throw new Error("SERVER_PRIVATE_KEY is required for server contract transactions.");
		const { address, abi, chainId } = readDeployment();
		if (chainId !== this.deployment.chainId || address.toLowerCase() !== this.deployment.address.toLowerCase()) {
			throw new Error("Contract deployment changed; restart the chain connection before submitting transactions.");
		}
		// Simulate first so a failing require() surfaces with its reason before any gas is spent.
		await this.publicClient.simulateContract({ address, abi, functionName, args, account });
		const classifyWriteError = (error: unknown): never => {
			throw retainUnconfirmed ? new ChainWriteUnconfirmedError(functionName, error) : error;
		};
		const hash = await wallet.writeContract({ address, abi, functionName, args, account, chain: null }).catch(classifyWriteError);
		const receipt = await this.publicClient.waitForTransactionReceipt({ hash }).catch(classifyWriteError);
		if (receipt.status !== "success") throw new Error(`${functionName} reverted (tx ${hash})`);
	}

	assignProviders(jobId: number, providers: string[]): Promise<void> {
		return this.write("assignProviders", [BigInt(jobId), providers]);
	}

	assignQuotedProviders(jobId: number, providers: string[], hourlyRates: bigint[]): Promise<void> {
		return this.write("assignQuotedProviders", [BigInt(jobId), providers, hourlyRates], true);
	}

	get supportsQuotedPricing(): boolean {
		const functions = this.deployment.abi.flatMap(item => item.type === "function" ? [item.name] : []);
		return functions.includes("submitQuotedJob") && functions.includes("assignQuotedProviders");
	}

	// Milestone4 pays winning providers without an on-chain delivery receipt hook.
	get supportsDeliveryReceipts(): boolean {
		return this.deployment.abi.some(item => item.type === 'function' && item.name === 'verifyReceipt');
	}

	async getBuyerEscrow(wallets: readonly string[]): Promise<string | null> {
		const { address, abi } = this.deployment;
		if (!abi.some(item => item.type === "function" && item.name === "escrowed")) return null;

		try {
			const blockNumber = await this.escrowClient.getBlockNumber({ cacheTime: 0 });
			const addresses = new Set(wallets.map(wallet => getAddress(wallet)));
			const balances = await Promise.all([...addresses].map(wallet => this.escrowClient.readContract({
				address, abi, functionName: "escrowed", args: [wallet], blockNumber,
			}) as Promise<bigint>));
			return formatEther(balances.reduce((total, balance) => total + balance, 0n));
		} catch {
			return null;
		}
	}

	// getProviderCommitment -> (commitmentHash, outputHash, revealed, winning, requiredStake, stake).
	// The contract has no on-chain delivery receipt, so `delivered` is always false here.
	async getProviderDeliveryState(jobId: number, provider: string): Promise<{ outputHash: string; revealed: boolean; agreed: boolean; delivered: boolean }> {
		const [, outputHash, revealed, agreed] = await this.publicClient.readContract({
			address: this.deployment.address, abi: this.deployment.abi, functionName: 'getProviderCommitment',
			args: [BigInt(jobId), getAddress(provider)],
		}) as readonly [string, string, boolean, boolean, bigint, bigint];
		return { outputHash, revealed, agreed, delivered: false };
	}

	verifyReceipt(jobId: number, provider: string): Promise<void> {
		return this.write("verifyReceipt", [BigInt(jobId), provider]);
	}

	// Deadline-gated phase transitions. They're public on-chain; the server is just the default caller.
	// Closes staking: unstaked providers are dropped, then COMMIT starts (or NO_QUORUM refunds everyone).
	finalizeProviderSelection(jobId: number): Promise<void> {
		return this.write("finalizeProviderSelection", [BigInt(jobId)]);
	}

	startRevealPhase(jobId: number): Promise<void> {
		return this.write("startRevealPhase", [BigInt(jobId)]);
	}

	endRevealPhase(jobId: number): Promise<void> {
		return this.write("endRevealPhase", [BigInt(jobId)]);
	}

	endDeliveryPhase(jobId: number): Promise<void> {
		return this.write("endDeliveryPhase", [BigInt(jobId)]);
	}

	async getDeadlines(jobId: number): Promise<PhaseSnapshot> {
		const [status, pendingDeadline, commitDeadline, revealDeadline, deliveryDeadline] = await this.publicClient.readContract({
			address: this.deployment.address, abi: this.deployment.abi, functionName: "getDeadlines", args: [BigInt(jobId)],
		}) as readonly [number, bigint, bigint, bigint, bigint];
		return { status, pendingDeadline, commitDeadline, revealDeadline, deliveryDeadline };
	}

	// The latest block's timestamp: the clock the contract checks deadlines against.
	async chainTime(): Promise<bigint> {
		return (await this.publicClient.getBlock()).timestamp;
	}

	async listen(handle: (event: ChainEvent) => Promise<void>): Promise<void> {
		if (this.stopped) throw new Error("Chain connection has stopped.");
		if (this.handle) throw new Error("Chain listener is already registered.");
		this.handle = handle;
		this.monitor.start();
	}

	async stop(): Promise<void> {
		this.stopped = true;
		try { await this.monitor.stop(); }
		finally { this.provider.destroy(); }
	}
}
