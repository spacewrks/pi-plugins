// A folded-paper mark per identity: a subagent's, in every place the page names it (its card, a row of the agents
// list, a tab, its sender line, a message it sent). The mark is a pure function of the name, so the same agent looks
// the same everywhere and after a reload; nothing is stored.
//
// Identity only: a mark never replaces the name, and it is painted as a background, so the element keeps its text,
// its buttons and its accessible name.

/** The folded shapes, each a handful of polygons in a 20×20 box: paper creased, in the theme's own colors. */
const FOLDS: readonly (readonly string[])[] = [
	[
		"2,2 10,10 2,10",
		"3,11 11,11 7,15",
		"11,10 18,10 18,18",
		"10,2 18,2 14,6",
		"3,18 7,14 11,18",
		"3,2 9,2 17,10 11,10",
	],
	["1,3 9,6 9,13", "19,3 11,6 11,13", "1,3 1,11 9,13", "19,3 19,11 11,13", "4,18 9,13 4,12", "16,18 11,13 16,12"],
	["10,1 14,5 5,14 1,10", "15,6 19,10 10,19 6,15", "1,10 10,1 10,10", "10,19 19,10 10,10"],
	["1,9 10,1 10,9", "11,1 19,10 11,10", "19,11 10,19 10,11", "9,19 1,10 9,10", "1,9 10,5 10,9", "19,11 10,15 10,11"],
	["1,16 5,3 10,10", "5,3 15,3 10,10", "15,3 19,16 10,10", "1,16 10,10 6,16", "19,16 10,10 14,16"],
	[
		"1,5 9,1 9,10",
		"19,5 11,1 11,10",
		"2,6 9,11 9,19 2,15",
		"18,6 11,11 11,19 18,15",
		"2,6 9,11 2,15",
		"18,6 11,11 18,15",
	],
	["2,2 10,2 2,10", "11,2 18,2 18,10", "2,11 2,18 10,18", "11,18 18,18 18,11", "10,3 17,10 10,17", "10,3 3,10 10,17"],
	["1,5 10,10 6,15", "19,5 10,10 14,15", "2,4 9,1 9,8", "18,4 11,1 11,8", "6,15 10,10 10,19", "14,15 10,10 10,19"],
];

/** The colors a mark may take, by hue: coral and gold for warmth, blues and greens for coolness. */
const HUES: readonly number[] = [31, 169, 257, 347, 201, 274, 39, 186, 14, 221, 315, 151];

/** A mark as the page paints it. */
export type IdentityMark = {
	/** The name the mark was made for. */
	readonly name: string;
	/** The shape's place among the folds. */
	readonly shape: number;
	/** The color's hue, in degrees. */
	readonly hue: number;
	/** The picture, as an SVG document. */
	readonly svg: string;
	/** The same, as a CSS `url()` a background can take. */
	readonly url: string;
};

/** FNV-1a over `name`: the same for every reader and every reload, so an agent keeps its mark. */
export function hashOf(name: string): number {
	let hash = 2166136261;
	for (const character of name) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
	return hash;
}

/** The mark of `name`: its folded shape and its colors, both from the name alone. */
export function markFor(name: string): IdentityMark {
	const hash = hashOf(name);
	const shape = hash >>> 8;
	const hue = HUES[(hash >>> 16) % HUES.length] ?? 0;
	const fold = FOLDS[shape % FOLDS.length] ?? FOLDS[0] ?? [];
	const cool = hue > 100 && hue < 200;
	const saturation = cool ? 54 : hue < 45 ? 88 : 73;
	const lights = cool ? [48, 65, 42, 51, 73, 58] : [64, 76, 55, 63, 80, 71];
	const polygons = fold
		.map((points, i) => `<polygon points="${points}" fill="hsl(${hue} ${saturation}% ${lights[i] ?? 60}%)"/>`)
		.join("");
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20">${polygons}</svg>`;
	const url = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
	return { name, shape: shape % FOLDS.length, hue, svg, url };
}

/** The elements that name an agent, by the attribute that names it. */
export const IDENTITIES = [
	"[data-subagent-card]",
	"[data-subagents-row]",
	'[data-transcript-sender="subagent"]',
	'[data-pane-tab^="side:pi.subagents.pane/"]',
	'[data-coding-chip^="side:pi.subagents.pane/"]',
].join(",");

/** The CSS property a mark is painted through. */
export const MARK = "--sw-transcript-agent-mark";

/** The agent `node` names, from the attribute that names it, else from its text. */
export function nameOf(node: HTMLElement): string | undefined {
	const data = node.dataset;
	const tab = data.paneTab === undefined && data.codingChip === undefined ? null : node.querySelector("[role=tab]");
	const name =
		data.subagentCard ||
		data.subagentsRow ||
		tab?.getAttribute("title") ||
		tab?.querySelector("[data-pane-title]")?.textContent ||
		node.textContent?.split(" · ")[0]?.trim();
	return name === undefined || name === "" ? undefined : name;
}

/** Paints `node`'s agent mark; answers the mark it painted, or `undefined` where the node names no agent. */
export function paintMark(node: HTMLElement): IdentityMark | undefined {
	const name = nameOf(node);
	if (name === undefined) return undefined;
	const mark = markFor(name);
	node.style.setProperty(MARK, mark.url);
	return mark;
}

/** Takes a mark off `node`. */
export function clearMark(node: HTMLElement): void {
	node.style.removeProperty(MARK);
}
