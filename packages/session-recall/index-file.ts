// Reads `pi.search`'s index file. Its contract gives agents no cross-session search and its server object is its own, so
// this proof of concept opens the file itself: read only, and only in the one format it knows. An official agent
// search in `pi.search` should replace this file.

import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { EpochMs, SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { EntryId } from "@earendil-works/pi-roam/v1/worker";
import { GAP_TOKEN, matchOf, TOKEN_BREAK } from "./match.ts";

/** The index format (`PRAGMA user_version`) this reads: `pi.search`'s `FORMAT` in Pi Roam 1.12.0. */
export const INDEX_FORMAT = 2;

/** One matching message. */
export type IndexHit = {
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly entry: EntryId;
	readonly role: "user" | "assistant";
	readonly at: EpochMs;
	readonly snippet: string;
};

/**
 * The best `limit` matches of `query` in `sessions` alone, filtered in SQL so a session the caller may not read neither
 * takes a place in the answer nor is seen to match.
 */
export function searchIndex(
	path: string,
	{
		query,
		sessions,
		limit,
	}: { readonly query: string; readonly sessions: readonly SessionId[]; readonly limit: number },
): IndexHit[] {
	const match = matchOf(query);
	if (match === undefined || sessions.length === 0) return [];
	if (!existsSync(path)) throw new Error("session-recall: Pi's search index is missing");
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const format = db.prepare("PRAGMA user_version").get()?.user_version;
		if (format !== INDEX_FORMAT)
			throw new Error(`session-recall: Pi's search index has format ${format}, this plugin reads ${INDEX_FORMAT}`);
		const rows = db
			.prepare(
				`SELECT m.session, m.conversation, m.entry, m.role, m.messageAt AS at,
					snippet(message_search, 0, '', '', '…', 40) AS snippet
				FROM message_search JOIN messages m ON m.rowid = message_search.rowid
				WHERE message_search MATCH ? AND m.session IN (SELECT value FROM json_each(?))
				ORDER BY rank, m.messageAt DESC, m.session, m.entry DESC LIMIT ?`,
			)
			.all(match, JSON.stringify(sessions), limit);
		// The index's strict table holds only what `pi.search` checked against its schema.
		return (rows as unknown as IndexHit[]).map((row) => ({
			...row,
			snippet: row.snippet.replaceAll(GAP_TOKEN, "").replaceAll(TOKEN_BREAK, "").slice(0, 600),
		}));
	} finally {
		db.close();
	}
}
