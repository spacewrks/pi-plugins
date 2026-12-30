// Folding consecutive settled runs: which rows make a batch, what the line says, and — as important — that a row that
// is not Pi's own run breaks the batch and is never touched (a job line of spacewrks.interrupt, an answer, a message).

import assert from "node:assert/strict";
import { it } from "node:test";
import {
	ACTIVITY,
	batches,
	foldable,
	type RunFacts,
	type RunTexts,
	readRun,
	stepsInTrack,
	stepsOf,
	summarize,
} from "../runs.ts";

const texts: RunTexts = {
	summary: (runs, steps) => (steps === 0 ? `${runs} runs` : `${runs} runs · ${steps} steps`),
	run: (run, time) => `Run ${run}: ${time}`,
	open: (run, time) => `Show the steps of run ${run} (${time})`,
};

const run = (time: string, steps: number, failed = false): RunFacts => ({ time, steps, failed });

it("makes one batch per stretch of rows that are all runs", () => {
	const a = run("1s", 2);
	const b = run("2s", 3);
	const c = run("3s", 1);
	// Two in a row fold; a row that is not a run ends the batch, and the next run starts another.
	assert.deepEqual(batches([a, b, undefined, c]), [[a, b]]);
	assert.deepEqual(batches([a, undefined, b, c]), [[b, c]]);
	// One alone is no group: a single line reads better as Pi drew it.
	assert.deepEqual(batches([undefined, a, undefined]), []);
	assert.deepEqual(batches([a, b, c]), [[a, b, c]]);
	assert.deepEqual(batches([]), []);
});

it("says how many runs took how many steps, and keeps a run that failed in sight", () => {
	assert.equal(summarize([run("1s", 2), run("2s", 3)], texts), "2 runs · 5 steps");
	// A run that can't say how many steps it took leaves the number out rather than guessing.
	assert.equal(summarize([run("1s", 2), run("2s", 0)], texts), "2 runs");
	assert.deepEqual(stepsOf([run("1s", 2), run("2s", 3)]), { steps: 5, known: true });
	assert.deepEqual(stepsOf([run("1s", 0)]), { steps: 0, known: false });
	// A failed run keeps its own line, with its warning.
	assert.equal(foldable([run("1s", 2), run("2s", 3, true)]), false);
	assert.equal(foldable([run("1s", 2), run("2s", 3)]), true);
	assert.equal(foldable([run("1s", 2)]), false);
});

/** A stand-in for an element, with only what `readRun` reads. */
type Fake = Record<string, unknown>;

/**
 * Elanor's track: one item per step, the run's own line last, and — while a roll is under way — the leaving item too,
 * which is the one the drum's own transition marks.
 */
function trackOf(options: { readonly steps: number; readonly leaving?: boolean; readonly rolling?: boolean }): Fake {
	return {
		children: new Array(options.steps + 1 + (options.leaving === true ? 1 : 0)),
		style: { transition: options.rolling === true ? "transform 400ms cubic-bezier(0.2, 0, 0, 1)" : "" },
	};
}

/** A settled run's line: its newest item, its time at its end, and its steps as the track's items. */
function lineOf(options: {
	readonly steps?: number;
	readonly time?: string;
	readonly failed?: boolean;
	readonly active?: boolean;
	readonly working?: boolean;
	readonly leaving?: boolean;
	readonly rolling?: boolean;
}): Fake {
	const item: Fake = {
		parentElement: trackOf({
			steps: options.steps ?? 1,
			...(options.leaving === undefined ? {} : { leaving: options.leaving }),
			...(options.rolling === undefined ? {} : { rolling: options.rolling }),
		}),
		querySelector: (selector: string) =>
			options.failed === true && selector === '[data-semantic="negative"]' ? {} : null,
	};
	return {
		hasAttribute: (name: string) => options.active === true && name === "data-active",
		closest: () => null,
		querySelector: (selector: string) => {
			if (selector === "[data-current]") return item;
			if (selector === "[data-transcript-working]") return options.working === true ? {} : null;
			return null;
		},
		lastElementChild: { hasAttribute: () => true, textContent: options.time ?? "" },
		matches: () => true,
	};
}

/** A row: its activity line, or nothing at all where another plugin's entry (a job) or an answer is drawn. */
function rowOf(line: Fake | undefined): HTMLElement {
	return {
		querySelector: (selector: string) => (line !== undefined && selector === ACTIVITY ? line : null),
	} as unknown as HTMLElement;
}

it("reads a settled run from its row, and nothing at all from any other row", () => {
	const read = readRun(rowOf(lineOf({ steps: 3, time: "1.4s" })));
	assert.deepEqual(read === undefined ? undefined : { steps: read.steps, time: read.time, failed: read.failed }, {
		steps: 3,
		time: "1.4s",
		failed: false,
	});
	// A run that is going on is no summary, and a failed item is no batch.
	assert.equal(readRun(rowOf(lineOf({ active: true }))), undefined);
	assert.equal(readRun(rowOf(lineOf({ working: true }))), undefined);
	assert.equal(readRun(rowOf(lineOf({ failed: true })))?.failed, true);
});

it("counts a run's steps as its items, and never through a roll", () => {
	// One item per step, then the run's own line: three steps are four items.
	assert.equal(stepsInTrack(trackOf({ steps: 3 }) as unknown as HTMLElement), 3);
	assert.equal(stepsInTrack(trackOf({ steps: 1 }) as unknown as HTMLElement), 1);
	// A line with only its own item counts no steps, and a track with nothing in it is no line at all.
	assert.equal(stepsInTrack(trackOf({ steps: 0 }) as unknown as HTMLElement), 0);
	assert.equal(stepsInTrack({ children: [], style: { transition: "" } } as unknown as HTMLElement), 0);
	// A regression: while Elanor rolls an item out, the track holds the leaving item as well — five items for three
	// steps — and no reading of the items can tell that one from a step. So the count is not taken at all.
	assert.equal(stepsInTrack(trackOf({ steps: 3, leaving: true, rolling: true }) as unknown as HTMLElement), undefined);
	// Read as if it were settled, those five items would say four steps: the roll, not the count, decides.
	assert.equal(stepsInTrack(trackOf({ steps: 3, leaving: true }) as unknown as HTMLElement), 4);
});

it("does not fold a run whose line is still rolling, and folds it once the roll lands", () => {
	// The same regression, through a row: a run of three steps read mid-roll-out was folded as four.
	assert.equal(readRun(rowOf(lineOf({ steps: 3, leaving: true, rolling: true }))), undefined);
	assert.equal(readRun(rowOf(lineOf({ steps: 3, time: "1.4s" })))?.steps, 3);
});

it("never folds, hides or moves a row that is not Pi's own activity line", () => {
	// A run, a job line (spacewrks.interrupt's JobEntry: an entry of its own, with no activity line), then a run.
	const rows = [rowOf(lineOf({ steps: 2, time: "1s" })), rowOf(undefined), rowOf(lineOf({ steps: 1, time: "2s" }))];
	const found = batches(rows.map((row) => readRun(row)));
	// The job line broke the batch: neither run is folded into a line that would hide the job.
	assert.deepEqual(found, []);
	// And the runs on either side of a message are two batches, never one across it.
	const longer = [
		rowOf(lineOf({ steps: 2, time: "1s" })),
		rowOf(lineOf({ steps: 1, time: "2s" })),
		rowOf(undefined),
		rowOf(lineOf({ steps: 4, time: "3s" })),
		rowOf(lineOf({ steps: 5, time: "4s" })),
	];
	assert.equal(batches(longer.map((row) => readRun(row))).length, 2);
});
