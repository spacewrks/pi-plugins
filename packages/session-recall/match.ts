// Turns a query into an FTS5 MATCH expression over `pi.search`'s index, which splits Chinese, Japanese and Korean text
// into characters. The split has to be the index's own (`pi.search`'s `splitCjk`, format 2), so it is repeated here.

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u30fc\uff70]/u;

/** What the index puts between split characters, and at a real gap between them. */
export const TOKEN_BREAK = "\u001f";
export const GAP_TOKEN = "\ue000gap\ue000";

const BESIDE_CJK = new RegExp(`(?<=${CJK.source})(?=[\\p{L}\\p{N}])|(?<=[\\p{L}\\p{N}\\p{M}])(?=${CJK.source})`, "gu");
const BEFORE_GAP = new RegExp(`(?<=${CJK.source})(?=\\p{M}*[^\\p{L}\\p{N}\\p{M}][^\\p{L}\\p{N}]*${CJK.source})`, "gu");

function splitCjk(text: string): string {
	if (!CJK.test(text)) return text;
	return text.replace(BEFORE_GAP, TOKEN_BREAK + GAP_TOKEN).replace(BESIDE_CJK, TOKEN_BREAK);
}

/** Every term required, each a literal phrase; `undefined` when `query` has no word. No FTS5 syntax passes through. */
export function matchOf(query: string): string | undefined {
	const terms: string[] = [];
	for (const [, quoted, bare] of query.matchAll(/"([^"]*)"|(\S+)/g)) {
		const term = quoted ?? bare ?? "";
		const prefix = quoted === undefined && term.endsWith("*");
		const words = splitCjk(term).match(/[\p{L}\p{N}\p{M}\p{Co}_]+/gu);
		if (words !== null) terms.push(`"${words.join(" ")}"${prefix ? "*" : ""}`);
	}
	return terms.length === 0 ? undefined : terms.join(" AND ");
}

/** Whether `name` has every word of `query`, ignoring case and search syntax. */
export function nameHas(name: string, query: string): boolean {
	const words = query.toLowerCase().match(/[\p{L}\p{N}\p{M}_]+/gu) ?? [];
	const lower = name.toLowerCase();
	return words.length > 0 && words.every((word) => lower.includes(word));
}
