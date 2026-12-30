// A run's thinking, as a reader wants to see it while it streams: its newest block's heading and body, folded to
// plain words. The live state is what a page holds of the answer under way (`pi.live`), the entries what was committed;
// the parsing here is pure, so it is the same words whether the run is going on or ended.

/** One block of a thinking part: a heading the model wrote (a `#` line or a line of bold), and the words under it. */
export type ThoughtBlock = {
	/** Where the block sits: the part it is in and its place there, so a new block is a new key. */
	readonly key: string;
	readonly heading?: string;
	readonly body: string;
};

/** What a block still being written may end in: markers whose pair has not arrived yet. */
const OPEN_MARKERS = /\*\*|__|~~|`+/g;

/** `line` as words: markdown's pictures and links as their text, its emphasis and code markers gone. */
export function cleanPlain(line: string): string {
	return line
		.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		.replace(/`([^`]+)`/g, "$1")
		.replace(/\*\*([^*]+)\*\*/g, "$1")
		.replace(/__([^_]+)__/g, "$1")
		.replace(/~~([^~]+)~~/g, "$1")
		.replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, "$1$2")
		.replace(OPEN_MARKERS, "")
		.trim();
}

/** Whether `line` heads a block: a `#` line, a line of bold, or (the last line of a part still coming) an opening
 * `**` without its close yet, whose words are the heading so far. */
export function headingOf(line: string, lastLine: boolean): { readonly heading: string } | "pending" | undefined {
	const trimmed = line.trim();
	const atx = /^#{1,6}\s+(.+?)\s*$/.exec(trimmed);
	if (atx) {
		const heading = cleanPlain(atx[1] ?? "");
		return heading === "" ? "pending" : { heading };
	}
	const bold = /^\*\*(?!\s)(.+?)(?<!\s)\*\*\s*$/.exec(trimmed);
	if (bold && !(bold[1] ?? "").includes("**")) {
		const heading = cleanPlain(bold[1] ?? "");
		return heading === "" ? "pending" : { heading };
	}
	if (lastLine) {
		const open = /^\*\*([^*]*)$/.exec(trimmed);
		if (open) {
			const heading = cleanPlain(open[1] ?? "");
			return heading === "" ? "pending" : { heading };
		}
	}
	return undefined;
}

/** The blocks of one thinking part, in order: a heading opens one, the lines under it are its body. */
export function parseBlocks(raw: string): Array<{ index: number; heading?: string; bodyLines: string[] }> {
	const lines = raw.split("\n");
	let lastNonEmpty = -1;
	for (let i = lines.length - 1; i >= 0; i--) {
		if ((lines[i] ?? "").trim() !== "") {
			lastNonEmpty = i;
			break;
		}
	}
	const blocks: Array<{ index: number; heading?: string; bodyLines: string[] }> = [];
	let current: { index: number; heading?: string; bodyLines: string[] } | undefined;
	for (let i = 0; i <= lastNonEmpty; i++) {
		const line = lines[i] ?? "";
		if (line.trim() === "") continue;
		const match = headingOf(line, i === lastNonEmpty);
		if (match === "pending") continue;
		if (match) {
			current = { index: blocks.length, heading: match.heading, bodyLines: [] };
			blocks.push(current);
			continue;
		}
		const plain = cleanPlain(line);
		if (plain === "") continue;
		if (current === undefined) {
			current = { index: blocks.length, bodyLines: [] };
			blocks.push(current);
		}
		current.bodyLines.push(plain);
	}
	return blocks;
}

/** The newest block of `parts` (thinking parts, oldest first) that has words: the one a reader sees while a run
 * streams. */
export function latestBlock(parts: readonly string[]): ThoughtBlock | undefined {
	for (let p = parts.length - 1; p >= 0; p--) {
		const blocks = parseBlocks(parts[p] ?? "");
		for (let b = blocks.length - 1; b >= 0; b--) {
			const block = blocks[b];
			if (block === undefined) continue;
			const body = block.bodyLines.join("\n");
			if (block.heading !== undefined || body !== "") {
				return {
					key: `${p}:${block.index}`,
					...(block.heading === undefined ? {} : { heading: block.heading }),
					body,
				};
			}
		}
	}
	return undefined;
}

/** One thinking part of a message: its own words, a message of thinking only. */
type ThinkingPart = { readonly type: string; readonly thinking?: unknown };

/** A message's thinking parts, in order, leaving out the empty ones. */
export function thinkingParts(message: unknown): string[] {
	if (typeof message !== "object" || message === null) return [];
	const content = (message as { content?: unknown }).content;
	if (!Array.isArray(content)) return [];
	const parts: string[] = [];
	for (const part of content as readonly ThinkingPart[]) {
		if (part?.type !== "thinking") continue;
		const thinking = typeof part.thinking === "string" ? part.thinking : "";
		if (thinking.trim() !== "") parts.push(thinking);
	}
	return parts;
}

/** A view as the page holds it, as far as its thinking is read: its documents, and the entries it holds. */
export type ThoughtSource = {
	readonly docs?: Readonly<Record<string, unknown>> | undefined;
	readonly entries?: readonly unknown[] | undefined;
};

/**
 * The thinking `source` carries: the answer under way's while it streams (`pi.live`'s `generation.message`), else the
 * newest committed answer's. Nothing while neither has any.
 */
export function sourceThinking(source: ThoughtSource | null | undefined): string[] {
	if (source === null || source === undefined) return [];
	const live = source.docs?.["pi.live"] as { generation?: { message?: unknown } } | undefined;
	const streaming = thinkingParts(live?.generation?.message);
	if (streaming.length > 0) return streaming;
	const entries = source.entries ?? [];
	for (let i = entries.length - 1; i >= 0; i--) {
		const model = (entries[i] as { model?: readonly unknown[] } | undefined)?.model?.[0] as
			| { role?: string; content?: unknown }
			| undefined;
		if (model?.role !== "assistant") continue;
		const committed = thinkingParts(model);
		if (committed.length > 0) return committed;
	}
	return [];
}

/** Whether two blocks would read the same (a frame with no change renders nothing). */
export function sameBlock(a: ThoughtBlock | undefined, b: ThoughtBlock | undefined): boolean {
	return a?.key === b?.key && a?.heading === b?.heading && a?.body === b?.body;
}
