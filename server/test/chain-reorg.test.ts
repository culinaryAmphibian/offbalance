// After a reorg replaces the block the monitor checkpointed, the server rewinds a safe margin and
// replays instead of halting (which froze the Sepolia deployment until the checkpoint was fixed by hand).
import test from "node:test";
import assert from "node:assert/strict";
import { REORG_REWIND_BLOCKS, reorgRewind } from "../services/chain.ts";

const details = (blockNumber: number) => ({ checkpoint: { blockNumber, blockHash: `0x${"ab".repeat(32)}` }, actualBlockHash: `0x${"cd".repeat(32)}` });

test("a replaced checkpoint rewinds a safe margin below it", () => {
	assert.deepEqual(reorgRewind(details(12_243_097), 12_240_713), { rewindTo: 12_243_097 - REORG_REWIND_BLOCKS });
	assert.ok(REORG_REWIND_BLOCKS >= 32, "deeper than any Sepolia reorg seen in practice");
});

test("it never rewinds before the deployment's first block", () => {
	assert.deepEqual(reorgRewind(details(12_240_720), 12_240_713), { rewindTo: 12_240_712 });
	assert.deepEqual(reorgRewind(details(5), 0), { rewindTo: -1 }, "from the very start of a local chain");
});

test("the rewind is always below the checkpoint, as the monitor requires", () => {
	for (const [checkpoint, start] of [[100, 0], [100, 100], [12_243_097, 12_240_713], [65, 2]]) {
		assert.ok(reorgRewind(details(checkpoint), start).rewindTo < checkpoint);
	}
});
