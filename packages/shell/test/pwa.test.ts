import assert from "node:assert/strict";
import { it } from "node:test";
import { barColor, DARK_BAR, LIGHT_BAR, OPEN_DISTANCE_PX, opensDrawer } from "../pwa.ts";

it("paints the browser's bar in the colour of the frame the title bar stands on", () => {
	// The cool pale frame in light, the cool near-black panel in dark: the same two the stylesheet uses.
	assert.equal(barColor(false), LIGHT_BAR);
	assert.equal(barColor(true), DARK_BAR);
	assert.equal(LIGHT_BAR, "#f6f6f7");
	assert.equal(DARK_BAR, "#191919");
});

it("opens the drawer on a long swipe, or on a short fast one", () => {
	assert.equal(OPEN_DISTANCE_PX, 36);
	assert.equal(opensDrawer(40, 0), true);
	assert.equal(opensDrawer(36, 0), true);
	// Short and slow: the drawer stays shut, and the page keeps its gesture.
	assert.equal(opensDrawer(20, 0.1), false);
	assert.equal(opensDrawer(35, 0.2), false);
	// Short but flung.
	assert.equal(opensDrawer(20, 0.4), true);
	// Too short to be a swipe at all, however fast.
	assert.equal(opensDrawer(8, 2), false);
});
