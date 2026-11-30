// Deploys OffBalance to Sepolia and writes deployments/sepolia.json for the server
// (DEPLOYMENT_FILE) and clients. The deployer becomes OffBalance.server, so the server
// must run with this same key (SERVER_PRIVATE_KEY).
//
//   SEPOLIA_RPC_URL=https://... SEPOLIA_PRIVATE_KEY=0x... npm run deploy:sepolia
//   (or store both with `npx hardhat keystore set SEPOLIA_PRIVATE_KEY`, etc.)
//
// Set the server's CHAIN_START_BLOCK to the printed deploy block.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatEther } from "viem";
import { artifacts, network } from "hardhat";

const SEPOLIA_CHAIN_ID = 11155111;

const { viem } = await network.create({ network: "sepolia" });
const publicClient = await viem.getPublicClient();
const [deployer] = await viem.getWalletClients();

const chainId = await publicClient.getChainId();
if (chainId !== SEPOLIA_CHAIN_ID) throw new Error(`SEPOLIA_RPC_URL is chain ${chainId}, not Sepolia (${SEPOLIA_CHAIN_ID}).`);
const balance = await publicClient.getBalance({ address: deployer.account.address });
console.log(`Deployer ${deployer.account.address}: ${formatEther(balance)} ETH`);
if (balance === 0n) throw new Error("The deployer has no Sepolia ETH; fund it from a faucet first.");

const { contract, deploymentTransaction } = await viem.sendDeploymentTransaction("OffBalance", [], {
  client: { wallet: deployer },
});
console.log(`Deployment transaction ${deploymentTransaction.hash}; waiting for it to be mined...`);
const receipt = await publicClient.waitForTransactionReceipt({ hash: deploymentTransaction.hash });
if (receipt.status !== "success") throw new Error(`Deployment reverted in block ${receipt.blockNumber}.`);

const { abi } = await artifacts.readArtifact("OffBalance");
const outDir = path.join(import.meta.dirname, "..", "deployments");
await mkdir(outDir, { recursive: true });
await writeFile(path.join(outDir, "sepolia.json"), JSON.stringify({
  chainId: SEPOLIA_CHAIN_ID,
  address: contract.address,
  deployer: deployer.account.address,
  deployBlock: Number(receipt.blockNumber),
  transactionHash: deploymentTransaction.hash,
  abi,
}, null, 2));

console.log(`OffBalance deployed to ${contract.address} in block ${receipt.blockNumber} (gas used ${receipt.gasUsed}).`);
console.log(`Wrote deployments/sepolia.json. Server: CHAIN_START_BLOCK=${receipt.blockNumber}`);
console.log(`https://sepolia.etherscan.io/address/${contract.address}`);
