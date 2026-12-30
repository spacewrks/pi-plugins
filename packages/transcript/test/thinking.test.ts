// The working mark's board: Life's rules on a bounded 3×3 world, the frames they paint, and a page that stops painting
// when it is asked to.

import assert from "node:assert/strict";
import { it } from "node:test";
import {
	BEAT_MS,
	CELLS,
	COLORS,
	evolve,
	frameOf,
	LifeMark,
	LifeMarks,
	liveCells,
	movesNow,
	NEIGHBOURS,
	POSITIONS,
	SEED_MIN,
	seedBoard,
} from "../thinking.ts";

/** A random source that answers the same numbers every time, so a board can be asserted. */
const fixed = (values: readonly number[]): (() => number) => {
	let at = 0;
	return () => {
		const value = values[at % values.length] ?? 0;
		at++;
		return value;
	};
};

it("has nine cells, and the neighbours of a corner, an edge and the middle", () => {
	assert.equal(CELLS.length, 9);
	assert.deepEqual(NEIGHBOURS[0], [1, 3, 4]);
	assert.deepEqual(NEIGHBOURS[1], [0, 2, 3, 4, 5]);
	assert.deepEqual(NEIGHBOURS[4], [0, 1, 2, 3, 5, 6, 7, 8]);
	assert.equal(POSITIONS.length, 9);
	assert.equal(COLORS.length, 3);
});

it("plays Life, bounded: a line of three turns on its side and back", () => {
	// The middle column lives: 1, 4, 7.
	const column = (1 << 1) | (1 << 4) | (1 << 7);
	assert.deepEqual(liveCells(evolve(column)), [3, 4, 5]);
	assert.equal(evolve(evolve(column)), column);
	// An empty world stays empty, and a lone cell dies: the mark starts over instead.
	assert.equal(evolve(0), 0);
	assert.equal(evolve(1 << 4), 0);
	// A block of four in a corner is a still life, also on a world this small.
	const corner = (1 << 0) | (1 << 1) | (1 << 3) | (1 << 4);
	assert.equal(evolve(corner), corner);
	// A line of two dies: nothing is born beside it, and neither cell has three neighbours.
	assert.equal(evolve((1 << 1) | (1 << 2)), 0);
});

it("paints one shadow per cell, the comet's coral first", () => {
	const board = (1 << 1) | (1 << 4) | (1 << 7);
	const { frame } = frameOf(board, 0, 0);
	const shadows = frame.split(",");
	assert.equal(shadows.length, 9);
	// Three cells lit, six transparent, and only one leads in coral.
	assert.equal(shadows.filter((shadow) => shadow.endsWith(COLORS[0] ?? "")).length, 1);
	assert.equal(shadows.filter((shadow) => shadow.endsWith(COLORS[1] ?? "")).length, 1);
	assert.equal(shadows.filter((shadow) => shadow.endsWith(COLORS[2] ?? "")).length, 1);
	assert.equal(shadows.filter((shadow) => shadow.endsWith("transparent")).length, 6);
	// Every cell sits in its own place: the first shadow is the top-left corner's.
	assert.ok(shadows[0]?.startsWith(POSITIONS[0] ?? ""));
	assert.ok(shadows[8]?.startsWith(POSITIONS[8] ?? ""));
});

it("starts over from a lively board, never a blank one or one just seen", () => {
	// Every cell alive: not blank, but one of the boards just seen, so it must be refused.
	const all = 0b111111111;
	const board = seedBoard(fixed([0.5, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]), [all]);
	assert.ok(![0, all].includes(board));
	assert.ok(liveCells(board).length >= SEED_MIN);
	// A random source that never lands on a lively board still gets one.
	assert.ok(liveCells(seedBoard(() => 0, [0])).length >= SEED_MIN);
});

it("beats a mark through its own paint, and never leaves it blank or still", () => {
	const frames: string[] = [];
	const mark = new LifeMark((frame) => frames.push(frame), fixed([0.5, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]));
	mark.step();
	assert.equal(frames.length, 1);
	assert.notEqual(mark.board, 0);
	for (let beat = 0; beat < 40; beat++) mark.step();
	assert.equal(frames.length, 41);
	// No beat paints an empty board: the mark always shows life.
	for (const frame of frames) assert.ok(frame.includes("var(--sw-transcript-life-coral)"));
	assert.ok(frames.every((frame) => frame.split(",").length === 9));
});

it("beats every mark on one clock, and stops painting when the page says so", () => {
	const painted = new Map<object, number>();
	const marks = new LifeMarks(fixed([0.5, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1]));
	const transcript = {};
	const chip = {};
	const add = (key: object) => marks.add(key, () => painted.set(key, (painted.get(key) ?? 0) + 1));
	add(transcript);
	add(chip);
	const beats = () => [painted.get(transcript), painted.get(chip)];
	// Each mark paints at once, so a mark never waits a beat to appear.
	assert.deepEqual(beats(), [1, 1]);
	marks.beat();
	assert.deepEqual(beats(), [2, 2]);
	// One mark going takes nothing of the others with it.
	assert.equal(marks.drop(chip), true);
	marks.beat();
	assert.deepEqual(beats(), [3, 2]);
	// The page stopping lets every mark go, and no beat paints anything after it.
	assert.equal(marks.clear(), 1);
	assert.equal(marks.size, 0);
	marks.beat();
	assert.deepEqual(beats(), [3, 2]);
});

it("moves unless the page is hidden or less motion was asked for", () => {
	assert.equal(movesNow(false, false), true);
	assert.equal(movesNow(true, false), false);
	assert.equal(movesNow(false, true), false);
	assert.ok(BEAT_MS > 0);
});
