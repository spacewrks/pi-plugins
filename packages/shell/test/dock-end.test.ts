import assert from "node:assert/strict";
import { it } from "node:test";
import { BARS, keepMirror, sinkOf } from "../dock-end.ts";

it("puts the scroll-to-end button at the end of the subagents' bar where there is one", () => {
	assert.equal(sinkOf(["[data-subagents-bar]"]), "[data-subagents-bar]");
	assert.equal(sinkOf(["[data-subagents-bar]", "[data-interrupt-bar]"]), "[data-subagents-bar]");
});

it("it goes to the background jobs' bar where that is the only one, never over their chips", () => {
	// spacewrks.interrupt draws its bar in the dock's own row above the composer; its chip starts there, so the button
	// stands after it rather than across it.
	assert.equal(sinkOf(["[data-interrupt-bar]"]), "[data-interrupt-bar]");
});

it("with neither bar, nothing is copied: Pi's own button stays at the composer's trailing edge", () => {
	assert.equal(sinkOf([]), null);
	// Anything else in the dock is no bar of ours.
	assert.equal(sinkOf(["[data-coding-here-share]"]), null);
});

it("tries the bars in one order, whatever order the page has them in", () => {
	assert.deepEqual([...BARS], ["[data-subagents-bar]", "[data-interrupt-bar]"]);
	assert.equal(sinkOf(["[data-interrupt-bar]", "[data-subagents-bar]"]), "[data-subagents-bar]");
});

it("keeps a copy while its button is shown, on the page, where it was put", () => {
	const fine = { slotOnPage: true, showing: true, mirrorOnPage: true, sameDock: true };
	assert.equal(keepMirror(fine), true);
	// The reader went back to the end: Pi hides the button, and the copy goes with it.
	assert.equal(keepMirror({ ...fine, showing: false }), false);
	// Another session's dock, or one that went: the copy is in the wrong place and is made again.
	assert.equal(keepMirror({ ...fine, sameDock: false }), false);
	assert.equal(keepMirror({ ...fine, mirrorOnPage: false }), false);
	assert.equal(keepMirror({ ...fine, slotOnPage: false }), false);
});
