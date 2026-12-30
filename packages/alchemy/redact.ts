// Secret redaction: removes every known key value (and URL-encoded / JSON-escaped variants) from text, both one-shot
// and across streaming chunk boundaries. The detached supervisor carries its own copy of this logic (it is written to
// disk as a standalone script with no imports); `test/runner.test.ts` proves both copies scrub byte-by-byte output.

/** What each secret is replaced with. */
export const REDACTED = "[REDACTED]";

/**
 * Unique non-empty secret strings to scrub, longest first so a shorter secret never splits a longer one, plus the
 * URL-encoded and JSON-escaped spellings the same secret takes in a URL, a query string, or a JSON line.
 */
export function buildNeedles(values: Iterable<string>): readonly string[] {
	const set = new Set<string>();
	for (const raw of values) {
		// A key whose value is nothing but whitespace cannot be told from formatting, and redacting spaces would
		// destroy the log without protecting anything.
		if (raw.length === 0 || raw.trim().length === 0) continue;
		set.add(raw);
		const urlEncoded = encodeURIComponent(raw);
		if (urlEncoded !== raw) set.add(urlEncoded);
		const jsonEscaped = JSON.stringify(raw).slice(1, -1);
		if (jsonEscaped !== raw) set.add(jsonEscaped);
	}
	return [...set].sort((a, b) => b.length - a.length);
}

/** Replaces every needle in `text` with `[REDACTED]`. */
export function redactText(text: string, needles: readonly string[]): string {
	if (text.length === 0 || needles.length === 0) return text;
	let out = text;
	for (const needle of needles) {
		if (out.includes(needle)) out = out.replaceAll(needle, REDACTED);
	}
	return out;
}

/**
 * Streaming redactor that holds back a rolling tail of `maxNeedleLength - 1` characters so a secret split across
 * adjacent stdout/stderr chunks (a byte at a time, or split mid-token) is still caught and scrubbed before anything
 * is emitted or written to disk. A secret whose start is still held back is never emitted, so no prefix of one leaks.
 */
export class StreamRedactor {
	readonly #needles: readonly string[];
	readonly #tail: number;
	#pending = "";

	constructor(values: Iterable<string>) {
		this.#needles = buildNeedles(values);
		this.#tail = this.#needles.length === 0 ? 0 : this.#needles[0]!.length - 1;
	}

	/** Feeds `chunk` and returns the safe prefix ready to emit. */
	push(chunk: string): string {
		if (chunk.length === 0) return "";
		if (this.#needles.length === 0) return chunk;
		this.#pending = redactText(this.#pending + chunk, this.#needles);
		if (this.#pending.length <= this.#tail) return "";
		const cut = this.#pending.length - this.#tail;
		const ready = this.#pending.slice(0, cut);
		this.#pending = this.#pending.slice(cut);
		return ready;
	}

	/** Flushes any remaining buffered text after the stream closes. */
	flush(): string {
		const out = redactText(this.#pending, this.#needles);
		this.#pending = "";
		return out;
	}
}
