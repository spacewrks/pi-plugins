// A subagent's message folded to the line that says who wrote it: the disclosure opens and closes, and a message
// never gets a second one. The page's few pieces are stood in for: this code makes a button, which no test server has.

import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { MESSAGE, nextExpanded, summarizeMessage } from "../agent-message.ts";

/** A node as the disclosure builds one: attributes, a dataset, a style, and the children it was given. */
type Fake = {
	readonly attributes: Map<string, string>;
	readonly dataset: Record<string, string>;
	readonly style: {
		setProperty(name: string, value: string): void;
		getPropertyValue(name: string): string;
		removeProperty(name: string): void;
	};
	readonly properties: Map<string, string>;
	readonly children: Fake[];
	textContent: string;
	readonly listeners: Map<string, (() => void)[]>;
	readonly tag: string;
};

function make(tag: string): Fake {
	const properties = new Map<string, string>();
	const node: Fake = {
		tag,
		attributes: new Map(),
		dataset: {},
		properties,
		style: {
			setProperty: (name: string, value: string) => void properties.set(name, value),
			getPropertyValue: (name: string) => properties.get(name) ?? "",
			removeProperty: (name: string) => void properties.delete(name),
		},
		children: [],
		textContent: "",
		listeners: new Map(),
	};
	const element = node as Fake & Record<string, unknown>;
	element.setAttribute = (name: string, value: string) => void node.attributes.set(name, value);
	element.getAttribute = (name: string) => node.attributes.get(name) ?? null;
	element.hasAttribute = (name: string) => node.attributes.has(name);
	element.append = (...given: (Fake | string)[]) => {
		for (const child of given) {
			if (typeof child === "string") node.textContent += child;
			else node.children.push(child);
		}
	};
	element.prepend = (child: Fake) => {
		node.children.unshift(child);
	};
	element.addEventListener = (type: string, listener: () => void) => {
		node.listeners.set(type, [...(node.listeners.get(type) ?? []), listener]);
	};
	element.click = () => {
		for (const listener of node.listeners.get("click") ?? []) listener();
	};
	element.querySelector = (selector: string) => {
		// Only the one query the disclosure makes: a child of this node with the attribute.
		const name = /^:scope > \[([^\]=]+)\]$/.exec(selector)?.[1];
		if (name === undefined) return null;
		return node.children.find((child) => child.attributes.has(name) || name in child.dataset) ?? null;
	};
	return node;
}

let restore: (() => void) | undefined;
const withDocument = () => {
	const previous = (globalThis as { document?: unknown }).document;
	(globalThis as { document?: unknown }).document = { createElement: (tag: string) => make(tag) };
	restore = () => {
		(globalThis as { document?: unknown }).document = previous;
	};
};
afterEach(() => {
	restore?.();
	restore = undefined;
});

it("opens and closes at each press, and says which it is", () => {
	withDocument();
	const article = make("article");
	const sender = make("span");
	sender.textContent = "reviewer";
	sender.style.setProperty("--sw-transcript-agent-mark", 'url("data:image/svg+xml,mark")');
	const added = summarizeMessage(
		article as unknown as HTMLElement,
		sender as unknown as HTMLElement,
		(name) => `Message from ${name}`,
		"agent",
	);
	assert.equal(added, true);
	const button = article.children[0];
	assert.ok(button !== undefined);
	assert.ok(button.attributes.has(MESSAGE));
	assert.equal(button.attributes.get("aria-expanded"), "false");
	assert.equal(button.textContent, "Message from reviewer ");
	// The mark is the sender's, carried by the disclosure.
	assert.equal(
		button.children.at(-1)?.style.getPropertyValue("--sw-transcript-agent-mark"),
		'url("data:image/svg+xml,mark")',
	);

	(button as unknown as { click: () => void }).click();
	assert.equal(button.attributes.get("aria-expanded"), "true");
	(button as unknown as { click: () => void }).click();
	assert.equal(button.attributes.get("aria-expanded"), "false");

	// A message keeps the one disclosure it has, and an unnamed agent is still named.
	assert.equal(
		summarizeMessage(
			article as unknown as HTMLElement,
			sender as unknown as HTMLElement,
			(name) => `Message from ${name}`,
			"agent",
		),
		false,
	);
	const unnamed = make("article");
	const nameless = make("span");
	summarizeMessage(
		unnamed as unknown as HTMLElement,
		nameless as unknown as HTMLElement,
		(name) => `Message from ${name}`,
		"agent",
	);
	assert.equal(unnamed.children[0]?.textContent, "Message from agent ");
});

it("reads an expansion as its own opposite", () => {
	assert.equal(nextExpanded("false"), true);
	assert.equal(nextExpanded("true"), false);
	// Nothing said yet: the disclosure starts closed, so its first press opens it.
	assert.equal(nextExpanded(null), true);
});
