// What a script or command did so far, gathered in this process while it runs (`JobLog`), and the stored state people
// see of one in the background (`JobDoc`). A log is written only once its job is in the background: until then the
// transcript shows the call itself. The writes are paced and may be lost with a crash (Durable's deferred commits): a
// script that resumes makes its calls again, so its log fills anew; a job's end is written with its result, for good.

import { type ConversationId, defineDocFamily, type Tx } from "@earendil-works/pi-roam/v1/worker";
import type { Job, JobCall } from "./contract.ts";
import { interruptPlugin } from "./plugin.ts";

/** What a job starts as. */
type JobSeed = Pick<Job, "tool" | "what" | "input" | "startedAt">;

/** The jobs of a conversation that went to the background, by their runner's task id; kept with the transcript. */
export const JobDoc = defineDocFamily<Job, JobSeed>({
	kind: interruptPlugin.id("job"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	family: true,
	initial: (seed) => ({ ...seed, status: "running", calls: [], earlier: 0, output: "" }),
	checkpointWhen: ({ status }) => status !== "running",
});

const INPUT_CHARS = 8_000;
const OUTPUT_CHARS = 8_000;
const CALL_OUTPUT_CHARS = 2_000;
const CALLS = 100;
/** How often a running job's log is written. */
const WRITE_MS = 300;

/** The start of a script or command, as a job keeps it. */
export const inputOf = (args: { readonly [key: string]: unknown }): string => {
	const source = [args.code, args.command].find((each) => typeof each === "string") ?? "";
	return source.length > INPUT_CHARS ? `${source.slice(0, INPUT_CHARS)}\n…` : source;
};

/** The end of an output, as a job keeps it: whole lines where they fit. */
export function tailOf(text: string, max = OUTPUT_CHARS): string {
	if (text.length <= max) return text;
	const cut = text.slice(-max);
	const line = cut.indexOf("\n");
	return line >= 0 && line < max / 2 ? cut.slice(line + 1) : cut;
}

/** What a tool call does, in a line: a command, a path, else the tool's own words. */
export function callLabel(tool: string, args: { readonly [key: string]: unknown }): string {
	const said = [args.command, args.path, args.query, args.url, args.name].find(
		(each) => typeof each === "string" && each.trim() !== "",
	) as string | undefined;
	const line = said?.trim().split("\n")[0]?.slice(0, 200);
	if (tool === "bash" || tool === "powershell") return line ?? tool;
	// `pi__docs__tools__read` reads "docs read", `mcp__linear__list_issues` "linear list issues".
	const parts = tool.split("__").filter((part) => !["pi", "mcp", "tools"].includes(part));
	const words = parts.slice(-2).join(" ").replaceAll("_", " ");
	return line === undefined ? words : `${words} ${line}`;
}

/** The last line of `output` that says something. */
const lastLine = (output: string): string =>
	output
		.split("\n")
		.map((line) => line.trim())
		.findLast((line) => line !== "")
		?.slice(0, 200) ?? "";

/** One running script's or command's log. */
export class JobLog {
	readonly #calls = new Map<string, JobCall>();
	#earlier = 0;
	#output = "";
	#write: ((log: JobLog) => Promise<void>) | undefined;
	#timer: ReturnType<typeof setTimeout> | undefined;
	#writing: Promise<void> = Promise.resolve();

	/** The end of the output so far. */
	get output(): string {
		return this.#output;
	}

	/** What it is at, in a line. */
	get now(): string {
		return [...this.#calls.values()].at(-1)?.label ?? lastLine(this.#output);
	}

	get steps(): number {
		return this.#earlier + this.#calls.size;
	}

	/** A call begins; one made again under its key (a resumed script) starts anew. */
	begin(key: string, tool: string, args: { readonly [key: string]: unknown }, startedAt: number): void {
		const label = callLabel(tool, args);
		if (!this.#calls.has(key) && this.#calls.size >= CALLS) {
			const oldest = this.#calls.keys().next().value as string;
			this.#calls.delete(oldest);
			this.#earlier++;
		}
		this.#calls.set(key, { key, tool, label, status: "running", startedAt, output: "" });
		this.#changed();
	}

	/** Call `key` ended; `text` is its output where none came while it ran. */
	end(key: string, failed: boolean, durationMs: number | undefined, text: string): void {
		const call = this.#calls.get(key);
		if (call === undefined) return;
		this.#calls.set(key, {
			...call,
			status: failed ? "failed" : "done",
			...(durationMs === undefined ? {} : { durationMs }),
			output: call.output === "" ? tailOf(text, CALL_OUTPUT_CHARS) : call.output,
		});
		this.#changed();
	}

	/** Output came: the job's own, or its call `key`'s. */
	append(text: string, key?: string): void {
		if (key === undefined) this.#output = tailOf(this.#output + text);
		else {
			const call = this.#calls.get(key);
			if (call === undefined) return;
			this.#calls.set(key, { ...call, output: tailOf(call.output + text, CALL_OUTPUT_CHARS) });
		}
		this.#changed();
	}

	/** From now on the log is written with `write`, at once and as it changes: its job is in the background. */
	follow(write: (log: JobLog) => Promise<void>): void {
		this.#write = write;
		this.#flush();
	}

	/** Writes what is left and stops; the job's end is not the log's to write. */
	async close(): Promise<void> {
		clearTimeout(this.#timer);
		if (this.#write !== undefined) this.#flush();
		this.#write = undefined;
		await this.#writing;
	}

	/** Puts the log into `job`. */
	into(job: Job): void {
		job.calls = [...this.#calls.values()];
		job.earlier = this.#earlier;
		job.output = this.#output;
	}

	#changed(): void {
		if (this.#write === undefined || this.#timer !== undefined) return;
		this.#timer = setTimeout(() => this.#flush(), WRITE_MS);
	}

	#flush(): void {
		clearTimeout(this.#timer);
		this.#timer = undefined;
		const write = this.#write;
		if (write === undefined) return;
		// One write at a time. A refused one is the call's end (a Stop, a close), which the runner records.
		this.#writing = this.#writing.then(() => write(this)).catch(() => {});
	}
}

/** Job `job` of conversation `id` in `tx`, if it went to the background: reading one that didn't would make it. */
export const jobIn = (tx: Tx, id: ConversationId, job: string, seed: JobSeed) => tx.doc(JobDoc, id, job, seed);
