// An agent's mark: the same for the same name, every time and everywhere, and a picture a background can take.

import assert from "node:assert/strict";
import { it } from "node:test";
import { clearMark, hashOf, IDENTITIES, MARK, markFor, nameOf, paintMark } from "../agent-marks.ts";

/** A stand-in for an element, with only what the marks read. */
type Fake = {
	readonly dataset: Record<string, string>;
	readonly style: Map<string, string>;
	readonly textContent?: string;
	readonly querySelector?: (selector: string) => unknown;
};

const elementOf = (fake: Fake) =>
	({
		dataset: fake.dataset,
		textContent: fake.textContent ?? "",
		style: {
			setProperty: (name: string, value: string) => void fake.style.set(name, value),
			getPropertyValue: (name: string) => fake.style.get(name) ?? "",
			removeProperty: (name: string) => void fake.style.delete(name),
		},
		querySelector: (selector: string) => fake.querySelector?.(selector) ?? null,
	}) as unknown as HTMLElement;

it("hashes a name the same way in every reader, and every reload", () => {
	assert.equal(hashOf("reviewer"), hashOf("reviewer"));
	assert.notEqual(hashOf("reviewer"), hashOf("reviewer "));
	// A 32-bit value: it fits a page's arithmetic anywhere.
	assert.equal(hashOf("reviewer") >>> 0, hashOf("reviewer"));
	assert.ok(Number.isSafeInteger(hashOf("a longer agent name, with spaces")));
});

it("makes one mark per name, and tells two names apart", () => {
	const first = markFor("reviewer");
	const again = markFor("reviewer");
	assert.deepEqual(again, first);
	assert.equal(first.name, "reviewer");
	assert.ok(first.shape >= 0 && first.shape < 8);
	assert.ok(first.hue > 0 && first.hue < 360);
	// Nothing random: the same shape and colors for the same name, in another page and another process.
	assert.equal(markFor("reviewer").svg, first.svg);

	const names = ["reviewer", "builder", "tester", "researcher", "one", "two"];
	const marks = names.map(markFor);
	for (const mark of marks) assert.ok(mark.svg.startsWith("<svg"));
	// Different names are different pictures (one shape, another shade, or both).
	assert.equal(new Set(marks.map((mark) => mark.svg)).size, names.length);
});

it("makes a picture a background takes, and nothing a page must parse", () => {
	const mark = markFor("reviewer");
	assert.ok(mark.url.startsWith('url("data:image/svg+xml,'));
	assert.ok(mark.url.endsWith('")'));
	const encoded = mark.url.slice('url("data:image/svg+xml,'.length, -'")'.length);
	// What a stylesheet decodes: the very same document, with no unescaped quote to end the url early.
	assert.equal(decodeURIComponent(encoded), mark.svg);
	assert.equal(mark.svg.includes('"'), true);
	assert.equal(encoded.includes('"'), false);
	// A stylesheet reads no raw markup from it: every tag's bracket is escaped.
	assert.equal(encoded.includes("%3Cpolygon"), true);
});

it("names an agent from what the page says, and leaves a nameless element alone", () => {
	assert.equal(nameOf(elementOf({ dataset: { subagentCard: "reviewer" }, style: new Map() })), "reviewer");
	assert.equal(nameOf(elementOf({ dataset: { subagentsRow: "builder" }, style: new Map() })), "builder");
	// A tab names its agent by its title, else by the title it draws.
	const tab = { getAttribute: () => "tester", querySelector: () => null };
	assert.equal(
		nameOf(
			elementOf({ dataset: { paneTab: "side:pi.subagents.pane/3" }, style: new Map(), querySelector: () => tab }),
		),
		"tester",
	);
	assert.equal(
		nameOf(
			elementOf({
				dataset: { paneTab: "side:pi.subagents.pane/3" },
				style: new Map(),
				querySelector: () => ({ getAttribute: () => null, querySelector: () => ({ textContent: "researcher" }) }),
			}),
		),
		"researcher",
	);
	// A sender line's words, up to what follows its name.
	assert.equal(nameOf(elementOf({ dataset: {}, style: new Map(), textContent: "reviewer · failed" })), "reviewer");
	assert.equal(nameOf(elementOf({ dataset: {}, style: new Map(), textContent: "  " })), undefined);
});

it("paints a mark on its element, and takes it off again", () => {
	const style = new Map<string, string>();
	const element = elementOf({ dataset: { subagentCard: "reviewer" }, style });
	const mark = paintMark(element);
	assert.deepEqual(mark, markFor("reviewer"));
	assert.equal(style.get(MARK), mark?.url);
	clearMark(element);
	assert.equal(style.has(MARK), false);
	// An element that names nobody is left as it is.
	assert.equal(paintMark(elementOf({ dataset: {}, style })), undefined);
});

it("looks for agents where the page draws them", () => {
	for (const selector of [
		"[data-subagent-card]",
		"[data-subagents-row]",
		'[data-transcript-sender="subagent"]',
		'[data-pane-tab^="side:pi.subagents.pane/"]',
	]) {
		assert.ok(IDENTITIES.includes(selector), `${selector} is one of the identities`);
	}
});
