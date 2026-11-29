// Chain.connect with an unreachable chain: CHAIN=on (deployments) must refuse to start, since
// database-only mode would accept jobs with no escrow; with CHAIN unset it falls back to null.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const chainModule = path.join(import.meta.dirname, "..", "services", "chain.ts");
const script = `const { Chain } = await import(${JSON.stringify(chainModule)});
try { console.log(JSON.stringify({ chain: await Chain.connect() })); }
catch (error) { console.log(JSON.stringify({ error: error.message })); }`;

async function connect(chain: string | undefined): Promise<{ chain?: null; error?: string }> {
	const env: NodeJS.ProcessEnv = { ...process.env, DEPLOYMENT_FILE: path.join(import.meta.dirname, "no-such-deployment.json"),
		RPC_URL: "http://127.0.0.1:1" };
	delete env.CHAIN;
	if (chain !== undefined) env.CHAIN = chain;
	const { stdout } = await run(process.execPath, ["--input-type=module", "-e", script], { env, timeout: 20_000 });
	return JSON.parse(stdout.trim().split("\n").pop()!);
}

test("CHAIN=on refuses to run database-only when the chain is unavailable", async () => {
	const result = await connect("on");
	assert.match(result.error ?? "", /CHAIN=on but the chain is unavailable/);
});

test("CHAIN unset falls back to database-only", async () => {
	assert.deepEqual(await connect(undefined), { chain: null });
});

test("CHAIN=off skips the chain", async () => {
	assert.deepEqual(await connect("off"), { chain: null });
});
