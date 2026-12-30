// A run's thinking as a reader sees it: what heads a block, what its words say without markdown's marks, and which
// block a page shows while the run streams.

import assert from "node:assert/strict";
import { it } from "node:test";
import {
	cleanPlain,
	headingOf,
	latestBlock,
	parseBlocks,
	sameBlock,
	sourceThinking,
	thinkingParts,
} from "../thought.ts";

it("reads a block's heading as a heading's words", () => {
	assert.deepEqual(headingOf("## Checking the tests", false), { heading: "Checking the tests" });
	assert.deepEqual(headingOf("**Checking the tests**", false), { heading: "Checking the tests" });
	// A part still coming: its last line is an opening pair with nothing closed yet.
	assert.deepEqual(headingOf("**Checking", true), { heading: "Checking" });
	assert.equal(headingOf("**Checking", false), undefined);
	assert.equal(headingOf("Just words", false), undefined);
	// A heading whose words are only marks says nothing yet, so it is no block.
	assert.equal(headingOf("## **", false), "pending");
	assert.equal(headingOf("**", true), "pending");
});

it("takes markdown's marks out of a line, leaving what it says", () => {
	assert.equal(cleanPlain("**bold** and _not_ emphasized"), "bold and _not_ emphasized");
	assert.equal(cleanPlain("the `npm test` script"), "the npm test script");
	assert.equal(cleanPlain("see [the docs](https://pi.dev/docs)"), "see the docs");
	assert.equal(cleanPlain("![a picture](picture.png) shows"), "a picture shows");
	assert.equal(cleanPlain("~~gone~~ and *leaning*"), "gone and leaning");
	// Markers whose pair has not arrived yet are no words a person reads.
	assert.equal(cleanPlain("an open ** pair"), "an open  pair");
});

it("makes a block per heading, with the lines under it as its body", () => {
	const blocks = parseBlocks("## First\nOne line\nTwo lines\n\n## Second\nAnother line\n");
	assert.deepEqual(
		blocks.map((block) => ({ heading: block.heading, body: block.bodyLines })),
		[
			{ heading: "First", body: ["One line", "Two lines"] },
			{ heading: "Second", body: ["Another line"] },
		],
	);
	// Words before any heading are a block of their own, without one.
	const opening = parseBlocks("A thought first\n## Then a heading\nIts words");
	assert.deepEqual(
		opening.map((block) => block.heading),
		[undefined, "Then a heading"],
	);
});

it("shows the newest block of the newest part that has words", () => {
	assert.equal(latestBlock([]), undefined);
	assert.equal(latestBlock(["", "   "]), undefined);
	assert.deepEqual(latestBlock(["## One\nfirst words"]), {
		key: "0:0",
		heading: "One",
		body: "first words",
	});
	// The newest part wins, and inside it the newest block.
	assert.deepEqual(latestBlock(["## One\nold", "## Two\nnewer\n\n## Three\nnewest"]), {
		key: "1:1",
		heading: "Three",
		body: "newest",
	});
	// A newer part with nothing in it doesn't hide the one before.
	assert.deepEqual(latestBlock(["## One\nfirst", "  \n "]), { key: "0:0", heading: "One", body: "first" });
});

it("reads a message's thinking parts, and only those with words", () => {
	const message = {
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "first" },
			{ type: "text", text: "an answer" },
			{ type: "thinking", thinking: "  " },
			{ type: "thinking", thinking: "second" },
		],
	};
	assert.deepEqual(thinkingParts(message), ["first", "second"]);
	assert.deepEqual(thinkingParts(undefined), []);
	assert.deepEqual(thinkingParts({ content: "no parts" }), []);
});

it("prefers the answer streaming now, and falls back to the newest committed one", () => {
	const streaming = {
		docs: { "pi.live": { generation: { message: { content: [{ type: "thinking", thinking: "live" }] } } } },
		entries: [{ model: [{ role: "assistant", content: [{ type: "thinking", thinking: "older" }] }] }],
	};
	assert.deepEqual(sourceThinking(streaming), ["live"]);
	// No generation under way: the newest assistant entry that thought.
	const committed = {
		docs: { "pi.live": {} },
		entries: [
			{ model: [{ role: "assistant", content: [{ type: "thinking", thinking: "older" }] }] },
			{ model: [{ role: "user", content: [{ type: "text", text: "a question" }] }] },
			{ model: [{ role: "assistant", content: [{ type: "text", text: "an answer" }] }] },
		],
	};
	assert.deepEqual(sourceThinking(committed), ["older"]);
	assert.deepEqual(sourceThinking(undefined), []);
	assert.deepEqual(sourceThinking({ docs: {}, entries: [] }), []);
});

it("tells a block that changed from one that did not", () => {
	const block = { key: "0:0", heading: "One", body: "words" };
	assert.equal(sameBlock(block, { ...block }), true);
	assert.equal(sameBlock(block, { ...block, body: "other words" }), false);
	assert.equal(sameBlock(undefined, undefined), true);
});
