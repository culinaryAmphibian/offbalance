import { Schema, model, type InferSchemaType } from "mongoose";

// Content for GET /provider/tutorial.
const tutorialSchema = new Schema(
	{
		text: { type: String, required: true },
	},
	{ timestamps: true },
);

export type Tutorial = InferSchemaType<typeof tutorialSchema>;
export const TutorialModel = model("Tutorial", tutorialSchema);

export const DEFAULT_TUTORIAL = [
	"1. Install Docker and the OffBalance provider client (client/ in the repo): python3 -m venv .venv && .venv/bin/pip install -r requirements.txt",
	"2. Sign in on this website with your wallet. Copy the API key shown under Provider setup.",
	"3. Click \"Authorize provider client\" and copy the session key. Send it a little ETH (about 0.015): it pays your stake and gas.",
	"4. Run the client and paste both keys: .venv/bin/python main.py (add --sepolia for the hosted demo). It benchmarks your machine and reports the scores.",
	"5. Set your hourly price here. You'll be matched to jobs your machine meets.",
].join("\n");

// The tutorial is app content, not dev data: every server start makes sure one exists
// (an edited tutorial is kept). Returns true when it created the default.
export async function ensureDefaultTutorial(): Promise<boolean> {
	const result = await TutorialModel.updateOne({}, { $setOnInsert: { text: DEFAULT_TUTORIAL } }, { upsert: true });
	return result.upsertedCount > 0;
}
