// One page of a conversation's committed entries as quotes: words, tool calls by name (their arguments and results only
// when asked), and context markers. Thinking and images are named, never given.

import { type ConversationKey, conversationKey, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationId, EntryId, EntryRecord, Tx } from "@earendil-works/pi-roam/v1/worker";
import type { Said, TranscriptArgs, TranscriptPage } from "./own.ts";

/** The most characters one page gives, and one tool call's arguments or result. */
const PAGE_CHARS = 50_000;
const TOOL_CHARS = 8_000;

/** Reads the page `args` ask for from conversation `id`. */
export async function readTranscript(
	tx: Tx,
	id: ConversationId,
	{ entry, direction = "around", limit = 10, tools = false }: Omit<TranscriptArgs, "conversation">,
): Promise<TranscriptPage> {
	const before = async (from: EntryId | undefined, count: number) =>
		(
			await tx.scanEntries(
				{ conversationId: id, ...(from === undefined ? {} : { maxEntryId: (from - 1) as EntryId }) },
				count + 1,
			)
		).items;
	const after = async (from: EntryId, count: number) =>
		(await tx.scanEntries({ conversationId: id, minEntryId: (from + 1) as EntryId, order: "ascending" }, count + 1))
			.items;

	let records: EntryRecord[];
	let older = false;
	let newer = false;
	if (entry === undefined || direction === "before") {
		const found = await before(entry, limit);
		older = found.length > limit;
		newer = entry !== undefined;
		records = found.slice(0, limit).toReversed();
	} else if (direction === "after") {
		const found = await after(entry, limit);
		older = true;
		newer = found.length > limit;
		records = found.slice(0, limit);
	} else {
		const back = Math.floor((limit - 1) / 2);
		const on = limit - 1 - back;
		const self = await tx.scanEntries({ conversationId: id, minEntryId: entry, maxEntryId: entry }, 1);
		const [earlier, later] = [await before(entry, back), await after(entry, on)];
		older = earlier.length > back;
		newer = later.length > on;
		records = [...earlier.slice(0, back).toReversed(), ...self.items, ...later.slice(0, on)];
	}
	return page(conversationKey(id), records, {
		older,
		newer,
		tools,
		keep: direction === "after" ? "first" : "last",
		entry,
	});
}

type Page = {
	readonly older: boolean;
	readonly newer: boolean;
	readonly tools: boolean;
	/** Which end stays when the page is too long: the one the reader goes on from. */
	readonly keep: "first" | "last";
	readonly entry: EntryId | undefined;
};

/** `records` (oldest first) within the page's characters, with where to go on. Exported for its test. */
export function page(
	conversation: ConversationKey,
	records: readonly EntryRecord[],
	{ older, newer, tools, keep, entry }: Page,
): TranscriptPage {
	let truncated = false;
	const cut = (text: string, most: number) => {
		if (text.length <= most) return text;
		truncated = true;
		return `${text.slice(0, most)}… [${text.length - most} more characters]`;
	};
	const order = keep === "first" ? records : records.toReversed();
	// Around an entry, that entry comes first: it is what was asked for.
	const asked = order.filter((record) => record.id === entry);
	const kept: Said[] = [];
	const scanned = new Set<EntryId>();
	let room = PAGE_CHARS;
	for (const record of [...asked, ...order.filter((each) => each.id !== entry)]) {
		const said = quote(record, tools, cut);
		if (said !== undefined) {
			if (said.text.length > room && kept.length > 0) break;
			const text = cut(said.text, room);
			kept.push({ ...said, text });
			room -= text.length;
		}
		scanned.add(record.id);
	}
	const first = records.find(({ id }) => scanned.has(id))?.id;
	const last = records.findLast(({ id }) => scanned.has(id))?.id;
	return {
		conversation,
		entries: kept.sort((a, b) => a.entry - b.entry),
		...(first !== undefined && (older || first !== records[0]?.id) ? { older: first } : {}),
		...(last !== undefined && (newer || last !== records.at(-1)?.id) ? { newer: last } : {}),
		truncated,
	};
}

type Cut = (text: string, most: number) => string;

function quote(record: EntryRecord, tools: boolean, cut: Cut): Said | undefined {
	const entry = record.id;
	if (record.kind === "pi.compaction") return { entry, role: "marker", text: "[context compacted here]" };
	if (record.kind === "pi.reset") return { entry, role: "marker", text: "[new context]" };
	const message = record.model?.[0];
	switch (message?.role) {
		case "user": {
			const author = inputAuthor(record);
			const content =
				author !== undefined && typeof message.content !== "string"
					? saidParts(message.content, record)
					: message.content;
			const text = words(content);
			if (text === "") return undefined;
			return { entry, role: "user", ...(author === undefined ? {} : { author: author.name.slice(0, 200) }), text };
		}
		case "assistant": {
			const text = message.content
				.map((part) => {
					if (part.type === "text") return part.text;
					if (part.type !== "toolCall") return "";
					return tools
						? `[tool ${part.name}: ${cut(JSON.stringify(part.arguments), TOOL_CHARS)}]`
						: `[tool ${part.name}]`;
				})
				.filter(Boolean)
				.join("\n");
			return text === "" ? undefined : { entry, role: "assistant", text };
		}
		case "toolResult":
			if (!tools) return undefined;
			return {
				entry,
				role: "tool",
				text: `[${message.toolName}${message.isError ? " failed" : ""}]\n${cut(words(message.content), TOOL_CHARS)}`,
			};
		default:
			return undefined;
	}
}

function words(content: string | readonly { readonly type: string; readonly text?: string }[]): string {
	if (typeof content === "string") return content;
	return content
		.map((part) => (part.type === "text" ? (part.text ?? "") : `[${part.type}]`))
		.filter(Boolean)
		.join("\n");
}
