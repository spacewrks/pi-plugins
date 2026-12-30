// A fake `node_modules/.bin/alchemy` for tests: a project folder whose own executable records every call it gets
// (argv, cwd, the whole environment, HOME and whether it could write there) and then plays a plan of steps — stdout and
// stderr in chunks, a byte at a time, with pauses, files in HOME, sleeps, exit codes. The plan is a JSON file this
// helper writes beside the executable, and the executable's paths are baked into it: it takes nothing from the
// environment, which is exactly what a run test proves is clean.
//
// Nothing here is a real Alchemy: no case in `runner.test.ts` reaches a cloud, and no case reads a secret but this file's
// own temporary folders, which the test removes.

import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/**
 * One thing the fake executable does, in order. A bare string is written to stdout at once (`{ out: string }`).
 */
export type FakeStep =
	| string
	/** Writes `out` to stdout at once. */
	| { readonly out: string }
	/** Writes `err` to stderr at once. */
	| { readonly err: string }
	/** Writes each of `chunks` to stdout, pausing `gapMs` between them (a chunk boundary a secret can fall into). */
	| { readonly chunks: readonly string[]; readonly gapMs?: number }
	/** Writes `bytes` to stdout one byte at a time, pausing `gapMs` between bytes. */
	| { readonly bytes: string; readonly gapMs?: number }
	/** Writes `bytes` to stderr one byte at a time, pausing `gapMs` between bytes. */
	| { readonly errBytes: string; readonly gapMs?: number }
	/** Sleeps `sleepMs` (a run long enough to be seen, cancelled, or recovered). */
	| { readonly sleepMs: number }
	/** Writes `content` into a file `name` inside HOME (proving the isolated home is writable during the run). */
	| { readonly homeFile: string; readonly content?: string }
	/** Writes `content` to the absolute `file` (a marker a test reads after the run). */
	| { readonly file: string; readonly content?: string };

/** What the fake does for one command (`argv[0]`: `plan`, `deploy`, `destroy`, `state`). */
export type FakeCommand = {
	readonly steps?: readonly FakeStep[];
	/** The code to exit with (`0` by default). */
	readonly exitCode?: number;
};

/** A fake executable's behaviour: per command, and what anything else gets. */
export type FakePlan = {
	readonly commands?: Readonly<Record<string, FakeCommand>>;
	/** What a command without an entry of its own does. */
	readonly fallback?: FakeCommand;
};

/** One recorded call of the fake executable. */
export type FakeCall = {
	/** The arguments after the executable's path. */
	readonly argv: readonly string[];
	readonly cwd: string;
	/** The whole environment the fake saw: what a clean-environment test asserts on. */
	readonly env: Readonly<Record<string, string>>;
	/** `HOME` the fake saw. */
	readonly home: string;
	/** Whether the fake could create a file in `HOME` (it existed and was writable). */
	readonly homeWritable: boolean;
	/** Whether `HOME` is under the system's temporary folder. */
	readonly homeIsTemp: boolean;
	/** `HOME`'s last path segment (`pi-alchemy-home-...` for the run supervisor's home). */
	readonly homeName: string;
	readonly pid: number;
};

/** A project folder with a fake Alchemy executable in it. */
export type FakeProject = {
	/** The folder an Alchemy project lives in: its config file and `node_modules/.bin/alchemy`. */
	readonly folder: string;
	/** The executable's path (`<folder>/node_modules/.bin/alchemy`). */
	readonly bin: string;
	/** Every call the fake executable recorded, oldest first. */
	calls(): Promise<FakeCall[]>;
	/** The last call, or `undefined` when it was never run. */
	lastCall(): Promise<FakeCall | undefined>;
	/** Removes the folder. */
	remove(): Promise<void>;
};

/** The executable's source: reads its plan, records the call, then plays the steps. */
const SCRIPT = `#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";

const STATE = __STATE__;

function write(fd, text) {
	if (text.length === 0) return;
	writeSync(fd, text);
}

function pause(ms) {
	if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const argv = process.argv.slice(2);
const home = process.env.HOME ?? "";
let homeWritable = false;
try {
	mkdirSync(home, { recursive: true });
	const probe = join(home, "fake-alchemy-home-probe.txt");
	writeFileSync(probe, "probe");
	homeWritable = existsSync(probe);
} catch {}
appendFileSync(
	join(STATE, "calls.jsonl"),
	JSON.stringify({
		argv,
		cwd: process.cwd(),
		env: { ...process.env },
		home,
		homeWritable,
		homeIsTemp: home.startsWith(tmpdir()),
		homeName: basename(home),
		pid: process.pid,
	}) + "\\n",
);

const plan = JSON.parse(readFileSync(join(STATE, "plan.json"), "utf8"));
const command = (plan.commands && plan.commands[argv[0]]) || plan.fallback || {};

for (const step of command.steps || []) {
	if (typeof step === "string") write(1, step);
	else if (typeof step.out === "string") write(1, step.out);
	else if (typeof step.err === "string") write(2, step.err);
	else if (Array.isArray(step.chunks)) {
		for (const chunk of step.chunks) {
			write(1, chunk);
			pause(step.gapMs || 0);
		}
	} else if (typeof step.bytes === "string") {
		for (const byte of step.bytes) {
			write(1, byte);
			pause(step.gapMs || 0);
		}
	} else if (typeof step.errBytes === "string") {
		for (const byte of step.errBytes) {
			write(2, byte);
			pause(step.gapMs || 0);
		}
	} else if (typeof step.sleepMs === "number") pause(step.sleepMs);
	else if (typeof step.homeFile === "string") {
		try {
			writeFileSync(join(home, step.homeFile), step.content || "x");
		} catch {}
	} else if (typeof step.file === "string") {
		try {
			mkdirSync(dirname(step.file), { recursive: true });
			writeFileSync(step.file, step.content || "x");
		} catch {}
	}
}

process.exit(command.exitCode || 0);
`;

/**
 * Makes a project folder of its own whose `node_modules/.bin/alchemy` follows `plan`. The config file declares
 * `Stack("<stack>")` so a run detects the stack name without running anything.
 */
export async function fakeAlchemy(plan: FakePlan, options: { readonly stack?: string } = {}): Promise<FakeProject> {
	const folder = await realpath(await mkdtemp(join(tmpdir(), "alchemy-fake-project-")));
	const state = join(folder, ".fake");
	const bin = join(folder, "node_modules", ".bin", "alchemy");
	await mkdir(state, { recursive: true });
	await mkdir(dirname(bin), { recursive: true });
	await writeFile(
		join(folder, "alchemy.run.ts"),
		`export default await Stack(${JSON.stringify(options.stack ?? "FakeStack")}, { stage: process.env.STAGE });\n`,
		"utf8",
	);
	await writeFile(join(state, "plan.json"), JSON.stringify(plan), "utf8");
	await writeFile(bin, SCRIPT.replace("__STATE__", JSON.stringify(state)), { encoding: "utf8", mode: 0o755 });
	await chmod(bin, 0o755);
	return {
		folder,
		bin,
		calls: () => readCalls(state),
		lastCall: async () => (await readCalls(state)).at(-1),
		remove: () => rm(folder, { recursive: true, force: true }),
	};
}

async function readCalls(state: string): Promise<FakeCall[]> {
	try {
		const text = await readFile(join(state, "calls.jsonl"), "utf8");
		return text
			.split("\n")
			.filter((line) => line.length > 0)
			.map((line) => JSON.parse(line) as FakeCall);
	} catch {
		return [];
	}
}

/** A real process that writes `result` (a supervisor's `result.json`) into `runDir` after `afterMs`, then exits. */
export async function spawnResultWriter(
	runDir: string,
	result: unknown,
	afterMs: number,
): Promise<{ readonly pid: number; readonly kill: () => void }> {
	const script = join(runDir, "writer.mjs");
	await writeFile(
		script,
		`import { writeFileSync } from "node:fs";
setTimeout(() => {
	const body = ${JSON.stringify(JSON.stringify(result))};
	writeFileSync(process.argv[2], body, { encoding: "utf8", mode: 0o600 });
}, ${afterMs});
`,
		"utf8",
	);
	const child = spawn(process.execPath, [script, join(runDir, "result.json")], {
		detached: true,
		stdio: "ignore",
	});
	await new Promise<void>((resolve) => child.once("spawn", () => resolve()));
	if (child.pid === undefined) throw new Error("the result writer did not start");
	child.unref();
	return { pid: child.pid, kill: () => child.kill("SIGKILL") };
}
