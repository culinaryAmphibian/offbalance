// The provider tutorial is app content: a fresh database (production runs with SEED=0) must
// get the default one at server start, and an edited tutorial must never be overwritten.
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import mongoose from "mongoose";
import { DEFAULT_TUTORIAL, ensureDefaultTutorial, TutorialModel } from "../models/index.ts";

const uri = process.env.MONGODB_URI;

test("ensureDefaultTutorial creates the tutorial once and keeps an edited one", { skip: !uri }, async () => {
	await mongoose.connect(uri!, { dbName: `offbalance_tutorial_test_${randomUUID().replaceAll("-", "")}` });
	try {
		assert.equal(await ensureDefaultTutorial(), true, "a fresh database gets the default");
		assert.equal(await ensureDefaultTutorial(), false, "a second start creates nothing");
		assert.equal(await TutorialModel.countDocuments(), 1);
		assert.equal((await TutorialModel.findOne())!.text, DEFAULT_TUTORIAL);

		await TutorialModel.updateOne({}, { text: "edited" });
		assert.equal(await ensureDefaultTutorial(), false);
		assert.equal((await TutorialModel.findOne())!.text, "edited", "an edited tutorial is kept");
	} finally {
		await mongoose.connection.dropDatabase().catch(() => {});
		await mongoose.disconnect();
	}
});
