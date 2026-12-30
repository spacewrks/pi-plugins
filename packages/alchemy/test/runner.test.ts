// The runner, the store and redaction: a clean environment for Alchemy, secrets scrubbed everywhere and across chunk
// boundaries, one run at a time per stack+stage, detached runs recovered across reloads and restarts, and single secret
// outputs read on demand.
//
// Every Alchemy here is a fake executable (`test/fake-alchemy.ts`) that records the call it got and plays a plan; the
// cases that run the supervisor script itself do so in a temporary run folder of the test's own. No case reaches a cloud
// or Infisical, and every secret is a made-up string of this file, held in folders the test removes again.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT,
	type Ctx,
	defineFacet,
	isChordError,
	type PiRoamPrincipal,
	type Reference,
	sleep,
	uuidv7,
	withCancel,
} from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import { type ConnectionId, ConnectionKind, type RunCommand } from "../contract.ts";
import { alchemyPlugin } from "../plugin.ts";
import { buildNeedles, redactText, StreamRedactor } from "../redact.ts";
import {
	buildCleanEnv,
	detectStackName,
	executeAlchemyRun,
	type KeyBundle,
	normalizeChildResult,
	readStackSecretOutput,
	recoverRunningRuns,
	resolveTarget,
	settleBackgroundWatchers,
} from "../runner.ts";
import { SUPERVISOR_SCRIPT } from "../runner-supervisor.ts";
import { AlchemyStore, type RunningRow, serveStore } from "../store.ts";
import { fakeAlchemy, spawnResultWriter } from "./fake-alchemy.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** A master key's value, a service key's value (it needs URL encoding), and one that needs JSON escaping. */
const MASTER = "sk-live-very-secret-value";
const SERVICE = "service/secret+value";
const QUOTED = 'quote"and\\backslash';
const SECRETS = [MASTER, SERVICE, QUOTED];
/** Every spelling of those secrets that must never survive: raw, URL-encoded, JSON-escaped. */
const SPELLINGS = [...new Set(SECRETS.flatMap((s) => [s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1)]))];
/** The keys a run gets, as `server.ts` builds them. */
const KEYS: KeyBundle = {
	envKeys: { FAKE_MASTER_KEY: MASTER, FAKE_SERVICE_KEY: SERVICE },
	secretValues: SECRETS,
};
/** What the supervisor writes into `result.json`, when a case writes one by hand. */
const CHILD_RESULT = {
	exitCode: 0,
	signal: null,
	finishedAt: 1_700_000_000_000,
	stack: "FakeStack",
	summary: "+1 create",
	changes: [{ fqn: "FakeStack.Worker", logicalId: "Worker", resourceType: "Cloudflare.Worker", action: "create" }],
	resources: [{ fqn: "FakeStack.Worker", logicalId: "Worker", resourceType: "Cloudflare.Worker" }],
	outputs: '{"url":"https://fake.example","apiKey":"<redacted>"}',
	secretOutputs: ["apiKey"],
	log: "created FakeStack.Worker",
	error: "",
};

/** One `{kind:"log"}` line of Alchemy's `--log-format json` output. */
function logLine(message: string, level = "info"): string {
	return `${JSON.stringify({ kind: "log", level, data: { message } })}\n`;
}

/** One `{kind:"event"}` line of Alchemy's `--log-format json` output. */
function eventLine(data: Record<string, unknown>): string {
	return `${JSON.stringify({ kind: "event", data })}\n`;
}

/** One planned resource change, as Alchemy reports it. */
function changeLine(fqn: string, action = "create", resourceType = "Cloudflare.Worker"): string {
	return eventLine({
		type: "plan.resource.completed",
		fqn,
		logicalId: fqn.split(".").at(-1),
		resourceType,
		action,
	});
}

/** The store alone on a test host: what `server.ts` serves beside its thing (no vault and no thing needed here). */
const STORE_ONLY = defineFacet((host) => {
	serveStore(host);
});

let k: KindServer<typeof ConnectionKind>;
let store: Reference<typeof AlchemyStore>;
/** Folders this file made, removed when the file's host closes. */
const folders: string[] = [];

before(async () => {
	k = await kindServer(
		{ name: alchemyPlugin.name, root: ROOT, server: STORE_ONLY },
		ConnectionKind,
		BACKGROUND_CONTEXT,
	);
	store = await k.host.get(AlchemyStore, {}, BACKGROUND_CONTEXT);
});

after(async () => {
	await k.close();
	await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
});

/** A temporary folder of this file's, removed at the close. */
async function tempFolder(prefix: string): Promise<string> {
	const folder = await realpath(await mkdtemp(join(tmpdir(), prefix)));
	folders.push(folder);
	return folder;
}

/** A recent connection id of a case's own, so cases sharing the host never see each other's rows. */
function newConnection(): ConnectionId {
	return uuidv7() as ConnectionId;
}

/** Runs `fn` with a call context of its own. */
async function inRoot<T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return k.host.root((ctx) => fn(ctx), BACKGROUND_CONTEXT);
}

/** Waits for `done` to answer something true, then answers it; fails with `what` after `timeoutMs`. */
async function waitFor<T>(what: string, done: () => Promise<T | undefined | false>, timeoutMs = 15_000): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	while (true) {
		const value = await done();
		if (value !== undefined && value !== false) return value;
		if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
		await sleep(25, BACKGROUND_CONTEXT);
	}
}

/** The runs of `connection` the store still counts as running. */
async function runningRows(connection: ConnectionId): Promise<RunningRow[]> {
	const rows = await inRoot((ctx) => store.listRunning({}, ctx));
	return rows.filter((row) => row.connection === connection);
}

/** A pid that has certainly exited. */
async function deadPid(): Promise<number> {
	const child = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
	const pid = child.pid;
	assert.ok(pid !== undefined);
	await new Promise<void>((resolve) => child.once("exit", () => resolve()));
	return pid;
}

/** Starts a run row by hand, as `executeAlchemyRun` does before it spawns (and as a crash can leave it). */
async function startRunRow(at: {
	connection: ConnectionId;
	folder: string;
	stage: string;
	runDir: string;
	pid?: number;
	command?: RunCommand;
}): Promise<RunningRow> {
	const row = await inRoot(async (ctx) => {
		const acquired = await store.acquireRun(
			{
				connection: at.connection,
				command: at.command ?? "deploy",
				folder: at.folder,
				config: "alchemy.run.ts",
				stack: "FakeStack",
				stage: at.stage,
				who: "test",
				lockKey: JSON.stringify([at.folder, "alchemy.run.ts", at.stage]),
				runDir: at.runDir,
			},
			ctx,
		);
		assert.equal(acquired.acquired, true);
		assert.ok(acquired.id !== undefined);
		if (at.pid !== undefined) await store.attachPid({ connection: at.connection, id: acquired.id, pid: at.pid }, ctx);
		return (await runningRows(at.connection)).find((running) => running.id === acquired.id);
	});
	assert.ok(row !== undefined);
	return row;
}

/** Waits for `folder` to be gone (the supervisor deletes it right after writing its result), then says so. */
async function assertDeleted(folder: string): Promise<void> {
	await waitFor(`${folder} to be deleted`, async () => !existsSync(folder));
	assert.equal(existsSync(folder), false, `${folder} is deleted`);
}

/** Every spelling of every secret is gone from `text`, which is named by `where` in the failure. */
function assertGone(text: string, where: string): void {
	for (const spelling of SPELLINGS) assert.ok(!text.includes(spelling), `${where} has no '${spelling}'`);
}

describe("redaction", () => {
	it("scrubs a secret raw, URL-encoded and JSON-escaped", () => {
		const needles = buildNeedles(SECRETS);
		const text = `raw=${MASTER} url=${encodeURIComponent(SERVICE)} json=${JSON.stringify(QUOTED).slice(1, -1)}`;
		const clean = redactText(text, needles);
		assertGone(clean, "the redacted text");
		assert.equal(clean, "raw=[REDACTED] url=[REDACTED] json=[REDACTED]");
	});

	it("builds needles longest first, without empty or blank values", () => {
		const needles = buildNeedles(["ab", "", "   ", "abcd"]);
		assert.deepEqual(needles, ["abcd", "ab"]);
	});

	it("scrubs a secret split across adjacent chunks", () => {
		const redactor = new StreamRedactor(SECRETS);
		const emitted = redactor.push(`before ${MASTER.slice(0, 7)}`) + redactor.push(`${MASTER.slice(7)} after`);
		const rest = redactor.flush();
		assertGone(emitted + rest, "the stream");
		assert.equal(emitted + rest, "before [REDACTED] after");
	});

	it("scrubs a secret written a byte at a time, never emitting a prefix of one", () => {
		const text = `a ${QUOTED} b ${SERVICE} c`;
		const redactor = new StreamRedactor(SECRETS);
		let emitted = "";
		for (const byte of text) {
			emitted += redactor.push(byte);
			assertGone(emitted, "the bytes emitted so far");
		}
		emitted += redactor.flush();
		assert.equal(emitted, redactText(text, buildNeedles(SECRETS)));
	});

	it("scrubs every split point of a text holding secrets", () => {
		const text = `a ${MASTER} b ${encodeURIComponent(SERVICE)} c ${JSON.stringify(QUOTED).slice(1, -1)} d`;
		const expected = redactText(text, buildNeedles(SECRETS));
		for (let cut = 0; cut <= text.length; cut++) {
			const redactor = new StreamRedactor(SECRETS);
			const joined = redactor.push(text.slice(0, cut)) + redactor.push(text.slice(cut)) + redactor.flush();
			assert.equal(joined, expected, `split at ${cut}`);
			assertGone(joined, `the stream split at ${cut}`);
		}
	});

	it("holds back a trailing partial secret until the stream ends", () => {
		const redactor = new StreamRedactor([MASTER]);
		assert.equal(redactor.push("token: "), "");
		assert.equal(redactor.push(MASTER.slice(0, 5)), "", "a prefix of a secret is never emitted");
		assert.equal(redactor.push(MASTER.slice(5)), "", "nor is the short remainder after it");
		assert.equal(redactor.flush(), "token: [REDACTED]");
		assert.equal(redactor.flush(), "", "flushing twice adds nothing");
	});
});

describe("buildCleanEnv", () => {
	it("passes only PATH, TMPDIR, LANG and the plain-output switches, and the keys", () => {
		process.env.FAKE_HOST_SECRET = "host-only";
		const hostPath = `/opt/only-on-the-host:${process.env.PATH ?? ""}`;
		process.env.PATH = hostPath;
		try {
			const env = buildCleanEnv(KEYS.envKeys);
			assert.deepEqual(Object.keys(env).sort(), [
				"ALCHEMY_NO_TUI",
				"ALCHEMY_PLAIN",
				"FAKE_MASTER_KEY",
				"FAKE_SERVICE_KEY",
				"LANG",
				"NO_COLOR",
				"PATH",
				"TMPDIR",
			]);
			assert.equal(env.FAKE_HOST_SECRET, undefined, "nothing of the host's environment");
			assert.equal(env.LANG, "C.UTF-8");
			assert.equal(env.ALCHEMY_NO_TUI, "1");
			assert.equal(env.ALCHEMY_PLAIN, "1");
			assert.equal(env.NO_COLOR, "1");
			assert.equal(env.TMPDIR, tmpdir());
			const dirs = env.PATH!.split(":");
			const allowed = [
				dirname(process.execPath),
				join(homedir(), ".bun", "bin"),
				"/usr/local/bin",
				"/usr/bin",
				"/bin",
			];
			assert.equal(new Set(dirs).size, dirs.length, "no folder twice");
			for (const dir of dirs) assert.ok(allowed.includes(dir), `${dir} is a clean folder`);
			for (const dir of allowed) assert.ok(dirs.includes(dir), `${dir} is on the clean PATH`);
			assert.ok(!dirs.includes("/opt/only-on-the-host"), "no folder of the host's PATH");
		} finally {
			delete process.env.FAKE_HOST_SECRET;
			process.env.PATH = hostPath.slice("/opt/only-on-the-host:".length);
		}
	});

	it("keeps the clean PATH and switches even when a key is named like one", () => {
		const env = buildCleanEnv({ PATH: "/evil", NO_COLOR: "0", ALCHEMY_NO_TUI: "0" });
		assert.equal(env.PATH, buildCleanEnv({}).PATH);
		assert.equal(env.NO_COLOR, "1");
		assert.equal(env.ALCHEMY_NO_TUI, "1");
	});
});

describe("resolveTarget", () => {
	it("refuses a folder that does not exist, a traversing config, and a missing stack file", async () => {
		const folder = await tempFolder("alchemy-target-");
		await writeFile(join(folder, "alchemy.run.ts"), "export default 1;\n", "utf8");
		await assert.rejects(resolveTarget(join(folder, "nope")), /does not exist/);
		await assert.rejects(resolveTarget(folder, "../escape.ts"), /must stay inside folder/);
		await assert.rejects(resolveTarget(folder, "/etc/passwd"), /must be a relative path/);
		await assert.rejects(resolveTarget(folder, "missing.ts"), /does not exist in/);
		const target = await resolveTarget(folder);
		assert.equal(target.config, "alchemy.run.ts");
		assert.equal(target.folder, folder);
	});

	it("reads the stack name out of the entrypoint", async () => {
		const folder = await tempFolder("alchemy-target-");
		await writeFile(join(folder, "alchemy.run.ts"), 'const app = await Stack("My App", {});\n', "utf8");
		assert.equal(await detectStackName(join(folder, "alchemy.run.ts")), "My App");
		await writeFile(join(folder, "other.ts"), "export default {};\n", "utf8");
		assert.equal(await detectStackName(join(folder, "other.ts")), "");
	});
});

describe("normalizeChildResult", () => {
	it("refuses a result that is not one and defaults every field of one that is", () => {
		assert.equal(normalizeChildResult(undefined), undefined);
		assert.equal(normalizeChildResult({}), undefined, "without an exit code it is not a result yet");
		assert.equal(normalizeChildResult({ exitCode: "0" }), undefined);
		const result = normalizeChildResult({
			exitCode: 0,
			changes: [{ fqn: "A.B", action: "create" }, { fqn: "A.C", action: "flew" }, "nonsense"],
			resources: [{ fqn: "A.B" }, { logicalId: "no fqn" }],
			secretOutputs: ["key", 7],
			stack: "Stack",
		});
		assert.deepEqual(result, {
			exitCode: 0,
			signal: null,
			finishedAt: result!.finishedAt,
			stack: "Stack",
			summary: "",
			changes: [{ fqn: "A.B", logicalId: "A.B", resourceType: "", action: "create" }],
			resources: [{ fqn: "A.B", logicalId: "A.B", resourceType: "" }],
			outputs: "{}",
			secretOutputs: ["key"],
			log: "",
			error: "",
		});
	});
});

describe("AlchemyStore", () => {
	it("keeps a stack protected across deploys", async () => {
		const connection = newConnection();
		const at = { connection, stack: "App", stage: "prod" };
		await inRoot(async (ctx) => {
			await store.upsertStack(
				{
					...at,
					folder: "/x",
					config: "alchemy.run.ts",
					outputs: '{"url":"https://one"}',
					secretOutputs: [],
					resources: [],
					lastRunId: "r1",
				},
				ctx,
			);
			assert.equal(await store.setProtected({ ...at, protected: true }, ctx), true);
			await store.upsertStack(
				{
					...at,
					folder: "/x",
					config: "alchemy.run.ts",
					outputs: '{"url":"https://two"}',
					secretOutputs: ["token"],
					resources: [{ fqn: "App.Worker", logicalId: "Worker", resourceType: "Cloudflare.Worker" }],
					lastRunId: "r2",
				},
				ctx,
			);
			const row = await store.getStack(at, ctx);
			assert.equal(row?.protected, true, "protection survives a deploy");
			assert.equal(row?.outputs, '{"url":"https://two"}');
			assert.deepEqual(row?.secretOutputs, ["token"]);
			assert.equal(row?.lastRunId, "r2");
		});
	});

	it("gives one lock to one of two runs that ask for it at once", async () => {
		const connection = newConnection();
		const runDirs = await Promise.all([tempFolder("pi-alchemy-run-"), tempFolder("pi-alchemy-run-")]);
		const ask = (runDir: string) =>
			inRoot((ctx) =>
				store.acquireRun(
					{
						connection,
						command: "deploy",
						folder: "/x",
						config: "alchemy.run.ts",
						stack: "FakeStack",
						stage: "prod",
						who: "test",
						lockKey: JSON.stringify(["/x", "alchemy.run.ts", "prod"]),
						runDir,
					},
					ctx,
				),
			);
		const [first, second] = await Promise.all([ask(runDirs[0]!), ask(runDirs[1]!)]);
		assert.deepEqual(
			[first.acquired, second.acquired].sort(),
			[false, true],
			"exactly one of them acquires the lock",
		);
		const rows = await runningRows(connection);
		assert.equal(rows.length, 1, "one running row");
		assert.equal(rows[0]?.id, first.acquired ? first.id : second.id);
		// The row releases its lock only when it is finished.
		await inRoot((ctx) =>
			store.finishRun(
				{
					connection,
					id: rows[0]!.id,
					status: "succeeded",
					stack: "FakeStack",
					summary: "",
					changes: [],
					log: "",
					error: "",
				},
				ctx,
			),
		);
		assert.deepEqual(await runningRows(connection), []);
		const freed = await ask(runDirs[0]!);
		assert.equal(freed.acquired, true, "and a later run gets it");
	});

	it("removes a stack row and answers runs newest first", async () => {
		const connection = newConnection();
		const folder = await tempFolder("alchemy-store-");
		const runDir = await tempFolder("pi-alchemy-run-");
		const older = await startRunRow({
			connection,
			folder,
			stage: "prod",
			runDir,
			pid: await deadPid(),
			command: "plan",
		});
		await inRoot((ctx) =>
			store.finishRun(
				{
					connection,
					id: older.id,
					status: "succeeded",
					stack: "FakeStack",
					summary: "No changes",
					changes: [],
					log: "first",
					error: "",
				},
				ctx,
			),
		);
		const newerDir = await tempFolder("pi-alchemy-run-");
		const newer = await startRunRow({
			connection,
			folder,
			stage: "prod",
			runDir: newerDir,
			pid: await deadPid(),
			command: "deploy",
		});
		await inRoot((ctx) =>
			store.finishRun(
				{
					connection,
					id: newer.id,
					status: "failed",
					stack: "FakeStack",
					summary: "",
					changes: [],
					log: "second",
					error: "boom",
				},
				ctx,
			),
		);
		await inRoot(async (ctx) => {
			const page = await store.runs.ofConnection.page({ connection }, 10, ctx);
			assert.deepEqual(
				page.items.map((run) => [run.id, run.command, run.status]),
				[
					[newer.id, "deploy", "failed"],
					[older.id, "plan", "succeeded"],
				],
			);
			// A finished run cannot be finished again: the first answer stands.
			assert.equal(
				await store.finishRun(
					{
						connection,
						id: older.id,
						status: "failed",
						stack: "FakeStack",
						summary: "",
						changes: [],
						log: "overwritten",
						error: "",
					},
					ctx,
				),
				false,
			);
			const detail = await store.readRun({ connection, id: older.id }, ctx);
			assert.equal(detail.status, "succeeded");
			assert.equal(detail.log, "first");

			await store.upsertStack(
				{
					connection,
					stack: "App",
					stage: "prod",
					folder,
					config: "alchemy.run.ts",
					outputs: "{}",
					secretOutputs: [],
					resources: [],
					lastRunId: older.id,
				},
				ctx,
			);
			await store.deleteStack({ connection, stack: "App", stage: "prod" }, ctx);
			assert.equal(await store.getStack({ connection, stack: "App", stage: "prod" }, ctx), null);
			assert.equal(
				await store.findStack({ connection, folder, config: "alchemy.run.ts", stack: "", stage: "prod" }, ctx),
				null,
			);
		});
	});
});

describe("executeAlchemyRun", () => {
	it("gives Alchemy only the clean environment and an isolated home it deletes", async () => {
		const project = await fakeAlchemy({
			commands: {
				deploy: {
					steps: [
						eventLine({ type: "stack.info", stack: "FakeStack" }),
						{ homeFile: "ran.txt", content: "done" },
						changeLine("FakeStack.Worker"),
					],
				},
			},
		});
		process.env.FAKE_HOST_SECRET = "host-only";
		try {
			const connection = newConnection();
			const result = await inRoot((ctx) =>
				executeAlchemyRun({
					store,
					connection,
					command: "deploy",
					folder: project.folder,
					stage: "prod",
					who: "test",
					keys: KEYS,
					ctx,
				}),
			);
			assert.equal(result.status, "succeeded");
			assert.equal(result.stack, "FakeStack");
			assert.equal(result.summary, "+1 create");
			assert.deepEqual(result.changes, [
				{ fqn: "FakeStack.Worker", logicalId: "Worker", resourceType: "Cloudflare.Worker", action: "create" },
			]);
			const calls = await project.calls();
			assert.deepEqual(
				calls.map((call) => call.argv[0]),
				["deploy", "state"],
				"the deploy, then the state read of its outputs",
			);
			const call = calls[0]!;
			assert.deepEqual(call.argv, ["deploy", "--stage", "prod", "--no-input", "--log-format", "json", "--yes"]);
			assert.equal(call.cwd, project.folder);
			const clean = buildCleanEnv(KEYS.envKeys);
			assert.deepEqual(
				Object.keys(call.env).sort(),
				["HOME", "USERPROFILE", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", ...Object.keys(clean)].sort(),
			);
			assert.equal(call.env.FAKE_HOST_SECRET, undefined, "no variable of the host reaches Alchemy");
			assert.equal(call.env.PATH, clean.PATH);
			assert.equal(call.env.TMPDIR, clean.TMPDIR);
			assert.equal(call.env.LANG, "C.UTF-8");
			assert.equal(call.env.FAKE_MASTER_KEY, MASTER, "the stack's own keys do reach it");
			for (const each of calls) {
				assert.equal(each.homeWritable, true, "HOME is a usable folder during the run");
				assert.equal(each.homeIsTemp, true);
				assert.equal(each.homeName.startsWith("pi-alchemy-home-"), true);
				await assertDeleted(each.home);
			}
		} finally {
			delete process.env.FAKE_HOST_SECRET;
			await project.remove();
		}
	});

	it("deletes the isolated home of a failed run too, and stores no stack", async () => {
		const project = await fakeAlchemy({
			commands: { deploy: { steps: [logLine("cannot reach the provider", "error")], exitCode: 3 } },
		});
		try {
			const connection = newConnection();
			const result = await inRoot((ctx) =>
				executeAlchemyRun({
					store,
					connection,
					command: "deploy",
					folder: project.folder,
					stage: "prod",
					who: "test",
					keys: KEYS,
					ctx,
				}),
			);
			assert.equal(result.status, "failed");
			assert.match(result.error, /cannot reach the provider/);
			const call = await project.lastCall();
			assert.ok(call !== undefined);
			await assertDeleted(call.home);
			assert.equal(
				await inRoot((ctx) => store.getStack({ connection, stack: "FakeStack", stage: "prod" }, ctx)),
				null,
			);
		} finally {
			await project.remove();
		}
	});

	it("scrubs every spelling of every secret from the log, the outputs and the stack row", async () => {
		const project = await fakeAlchemy({
			commands: {
				deploy: {
					steps: [
						eventLine({ type: "stack.info", stack: "FakeStack" }),
						logLine(`master is ${MASTER}, url is ${encodeURIComponent(SERVICE)}`),
						{ chunks: ["json is ", JSON.stringify(QUOTED).slice(1, -1), "\n"], gapMs: 20 },
						{ errBytes: `stderr holds ${MASTER}\n`, gapMs: 5 },
						changeLine("FakeStack.Worker"),
					],
				},
				state: {
					steps: [
						{
							out: JSON.stringify({
								url: "https://fake.example",
								apiKey: { __redacted__: MASTER },
								nested: { token: { __redacted__: QUOTED } },
							}),
						},
					],
				},
			},
		});
		try {
			const connection = newConnection();
			const result = await inRoot((ctx) =>
				executeAlchemyRun({
					store,
					connection,
					command: "deploy",
					folder: project.folder,
					stage: "prod",
					who: "test",
					keys: KEYS,
					ctx,
				}),
			);
			assert.equal(result.status, "succeeded");
			assert.ok(result.log.includes("[REDACTED]"), "the log was scrubbed, not dropped");
			assertGone(result.log, "the log");
			assertGone(result.outputs, "the outputs");
			assert.deepEqual(result.secretOutputs, ["apiKey", "nested.token"]);
			assert.equal(JSON.parse(result.outputs).url, "https://fake.example");
			const stack = await inRoot((ctx) => store.getStack({ connection, stack: "FakeStack", stage: "prod" }, ctx));
			assert.ok(stack !== null);
			assertGone(stack.outputs, "the stored outputs");
			assert.deepEqual(stack.secretOutputs, ["apiKey", "nested.token"]);
			assert.deepEqual(stack.resources, [
				{ fqn: "FakeStack.Worker", logicalId: "Worker", resourceType: "Cloudflare.Worker" },
			]);
		} finally {
			await project.remove();
		}
	});

	it("scrubs a secret a failed run printed as its error", async () => {
		const project = await fakeAlchemy({
			commands: {
				deploy: {
					steps: [
						{ err: `${logLine(`provider refused key ${MASTER}`, "error")}` },
						{ out: `${logLine(`token ${encodeURIComponent(SERVICE)} rejected`, "fatal")}` },
						{ out: `Error: ${QUOTED} is not valid\n    at deploy (/app/alchemy.run.ts:12:9)\n` },
					],
					exitCode: 1,
				},
			},
		});
		try {
			const connection = newConnection();
			const result = await inRoot((ctx) =>
				executeAlchemyRun({
					store,
					connection,
					command: "deploy",
					folder: project.folder,
					stage: "prod",
					who: "test",
					keys: KEYS,
					ctx,
				}),
			);
			assert.equal(result.status, "failed");
			assertGone(result.error, "the error");
			assert.ok(result.error.length > 0, "the error still says what went wrong");
			const detail = await inRoot((ctx) => store.readRun({ connection, id: result.runId }, ctx));
			assert.equal(detail.status, "failed");
			assertGone(detail.error, "the stored error");
			assertGone(detail.log, "the stored log");
			assert.ok(detail.log.includes("[REDACTED]"));
		} finally {
			await project.remove();
		}
	});

	it("removes the stack row of a destroyed stack", async () => {
		const project = await fakeAlchemy({
			commands: {
				deploy: {
					steps: [
						eventLine({ type: "stack.info", stack: "FakeStack" }),
						{ homeFile: "ran.txt", content: "done" },
						changeLine("FakeStack.Worker"),
					],
				},
				destroy: { steps: [eventLine({ type: "stack.info", stack: "FakeStack" })] },
			},
		});
		try {
			const connection = newConnection();
			const run = (command: RunCommand) =>
				inRoot((ctx) =>
					executeAlchemyRun({
						store,
						connection,
						command,
						folder: project.folder,
						stage: "prod",
						who: "test",
						keys: KEYS,
						ctx,
					}),
				);
			assert.equal((await run("deploy")).status, "succeeded");
			assert.ok(await inRoot((ctx) => store.getStack({ connection, stack: "FakeStack", stage: "prod" }, ctx)));
			const destroyed = await run("destroy");
			assert.equal(destroyed.status, "succeeded");
			assert.equal(destroyed.summary, "No changes");
			assert.equal(
				await inRoot((ctx) => store.getStack({ connection, stack: "FakeStack", stage: "prod" }, ctx)),
				null,
				"the stack row is gone",
			);
			assert.deepEqual(
				(await project.calls()).map((call) => call.argv[0]),
				["deploy", "state", "destroy"],
			);
		} finally {
			await project.remove();
		}
	});

	it("rejects a second run of the same stage, naming the run that holds it", async () => {
		const project = await fakeAlchemy({
			commands: {
				deploy: { steps: [{ sleepMs: 700 }, logLine("first run finished"), changeLine("FakeStack.Worker")] },
			},
		});
		try {
			const connection = newConnection();
			const first = inRoot((ctx) =>
				executeAlchemyRun({
					store,
					connection,
					command: "deploy",
					folder: project.folder,
					stage: "prod",
					who: "test",
					keys: KEYS,
					ctx,
				}),
			);
			const active = await waitFor("the first run to hold the lock", async () => {
				const rows = await runningRows(connection);
				return rows.length === 1 && rows[0]?.pid !== undefined ? rows[0] : undefined;
			});
			await assert.rejects(
				inRoot((ctx) =>
					executeAlchemyRun({
						store,
						connection,
						command: "deploy",
						folder: project.folder,
						stage: "prod",
						who: "test",
						keys: KEYS,
						ctx,
					}),
				),
				(error: unknown) => {
					assert.ok(isChordError(error));
					assert.match(error.message, /already in progress/);
					assert.ok(error.message.includes(active.id), "the refusal names the run that holds it");
					const details = error.details as { message?: { key?: string } } | undefined;
					assert.equal(details?.message?.key, "alreadyRunning", "the page gets its own words for it");
					return true;
				},
			);
			assert.equal((await first).status, "succeeded");
			const calls = await project.calls();
			assert.equal(calls.filter((call) => call.argv[0] === "deploy").length, 1, "the refused run spawned nothing");
			assert.deepEqual(await runningRows(connection), []);
		} finally {
			await project.remove();
		}
	});

	it("runs two stages of the same folder at once", async () => {
		const project = await fakeAlchemy({
			commands: { deploy: { steps: [{ sleepMs: 400 }, changeLine("FakeStack.Worker")] } },
		});
		try {
			const connection = newConnection();
			const runStage = (stage: string) =>
				inRoot((ctx) =>
					executeAlchemyRun({
						store,
						connection,
						command: "deploy",
						folder: project.folder,
						stage,
						who: "test",
						keys: KEYS,
						ctx,
					}),
				);
			const [prod, dev] = await Promise.all([runStage("prod"), runStage("dev")]);
			assert.equal(prod.status, "succeeded");
			assert.equal(dev.status, "succeeded");
			assert.equal((await project.calls()).filter((call) => call.argv[0] === "deploy").length, 2);
			const stages = await inRoot(async (ctx) => {
				const page = await store.stacks.ofConnection.page({ connection }, 10, ctx);
				return page.items.map((row) => row.stage);
			});
			assert.deepEqual(stages, ["dev", "prod"]);
		} finally {
			await project.remove();
		}
	});

	it("keeps the stack files of one folder apart in the lock", async () => {
		const project = await fakeAlchemy({
			commands: { deploy: { steps: [{ sleepMs: 400 }, changeLine("FakeStack.Worker")] } },
		});
		await writeFile(join(project.folder, "alchemy.staging.ts"), 'export default await Stack("OtherStack", {});\n');
		try {
			const connection = newConnection();
			const run = (config: string) =>
				inRoot((ctx) =>
					executeAlchemyRun({
						store,
						connection,
						command: "deploy",
						folder: project.folder,
						config,
						stage: "prod",
						who: "test",
						keys: KEYS,
						ctx,
					}),
				);
			const [main, staging] = await Promise.all([run("alchemy.run.ts"), run("alchemy.staging.ts")]);
			assert.equal(main.status, "succeeded");
			assert.equal(staging.status, "succeeded", "another stack file of the same folder is not the same lock");
			const deploys = (await project.calls())
				.map((call) => call.argv.join(" "))
				.filter((argv) => argv.startsWith("deploy"));
			assert.deepEqual(deploys.sort(), [
				"deploy --stage prod --no-input --log-format json --config alchemy.staging.ts --yes",
				"deploy --stage prod --no-input --log-format json --yes",
			]);
		} finally {
			await project.remove();
		}
	});

	it("does not take a run that has not attached its pid for a dead orphan", async () => {
		const project = await fakeAlchemy({ commands: { deploy: { steps: [logLine("unused")] } } });
		try {
			const connection = newConnection();
			const runDir = await tempFolder("pi-alchemy-run-");
			const active = await startRunRow({ connection, folder: project.folder, stage: "prod", runDir });
			await assert.rejects(
				inRoot((ctx) =>
					executeAlchemyRun({
						store,
						connection,
						command: "deploy",
						folder: project.folder,
						stage: "prod",
						who: "test",
						keys: KEYS,
						ctx,
					}),
				),
				/already in progress/,
			);
			assert.deepEqual(
				(await runningRows(connection)).map((row) => row.id),
				[active.id],
				"the run without a pid keeps its lock",
			);
			assert.equal(existsSync(runDir), true, "and its run folder");
			// Leave nothing `running` behind for the cases that recover every running row.
			await recoverRunningRuns(store, BACKGROUND_CONTEXT, new Set(), { startupGraceMs: 0 });
		} finally {
			await project.remove();
		}
	});

	it("takes a run that never attached a pid once its grace window passed", async () => {
		const project = await fakeAlchemy({ commands: { deploy: { steps: [logLine("after the orphan")] } } });
		try {
			const connection = newConnection();
			const runDir = await tempFolder("pi-alchemy-run-");
			await writeFile(join(runDir, "log.txt"), "partial work", "utf8");
			const stale = await startRunRow({ connection, folder: project.folder, stage: "prod", runDir });
			await sleep(10, BACKGROUND_CONTEXT);
			const result = await inRoot((ctx) =>
				executeAlchemyRun({
					store,
					connection,
					command: "deploy",
					folder: project.folder,
					stage: "prod",
					who: "test",
					keys: KEYS,
					ctx,
					startupGraceMs: 0,
				}),
			);
			assert.equal(result.status, "succeeded");
			const orphan = await inRoot((ctx) => store.readRun({ connection, id: stale.id }, ctx));
			assert.equal(orphan.status, "failed");
			assert.match(orphan.error, /ended unexpectedly/);
			assert.equal(orphan.log, "partial work", "its partial log is kept");
			assert.equal(existsSync(runDir), false, "and its run folder removed");
		} finally {
			await project.remove();
		}
	});

	it("keeps a cancelled run's child alive and finishes its row in the background", async () => {
		const marker = join(await tempFolder("alchemy-marker-"), "done.txt");
		const project = await fakeAlchemy({
			commands: {
				deploy: {
					steps: [
						logLine("working"),
						{ sleepMs: 800 },
						{ file: marker, content: "done" },
						logLine("finished after the cancel"),
						changeLine("FakeStack.Worker"),
					],
				},
			},
		});
		try {
			const connection = newConnection();
			const cancel = withCancel(BACKGROUND_CONTEXT);
			const run = k.host.root(
				(ctx) =>
					executeAlchemyRun({
						store,
						connection,
						command: "deploy",
						folder: project.folder,
						stage: "prod",
						who: "test",
						keys: KEYS,
						ctx,
					}),
				cancel.context,
			);
			const active = await waitFor("the run to start", async () => {
				const rows = await runningRows(connection);
				return rows.length === 1 && rows[0]?.pid !== undefined ? rows[0] : undefined;
			});
			cancel.cancel("the person cancelled");
			await assert.rejects(run, () => true);
			assert.equal(existsSync(marker), false, "the child has not finished yet");
			await settleBackgroundWatchers();
			assert.equal(existsSync(marker), true, "the detached child ran to the end after the cancel");
			const detail = await inRoot((ctx) => store.readRun({ connection, id: active.id }, ctx));
			assert.equal(detail.status, "succeeded");
			assert.ok(detail.log.includes("finished after the cancel"));
			assert.deepEqual(await runningRows(connection), [], "the lock is released");
		} finally {
			await project.remove();
		}
	});
});

describe("the supervisor script", () => {
	/** Runs `SUPERVISOR_SCRIPT` as the runner does, with `payload` on stdin, and answers its exit code. */
	async function runSupervisor(runDir: string, payload: unknown): Promise<number> {
		const script = join(runDir, "supervisor.mjs");
		await writeFile(script, SUPERVISOR_SCRIPT, { encoding: "utf8", mode: 0o600 });
		const child = spawn(process.execPath, [script], {
			detached: true,
			stdio: ["pipe", "ignore", "ignore"],
			env: { PATH: buildCleanEnv({}).PATH, TMPDIR: tmpdir() },
		});
		child.stdin.end(JSON.stringify(payload));
		return new Promise<number>((resolve, reject) => {
			child.on("error", reject);
			child.on("close", (code) => resolve(code ?? -1));
		});
	}

	it("writes only scrubbed bytes to log.txt and result.json, and deletes the isolated home", async () => {
		const runDir = await tempFolder("pi-alchemy-run-");
		const project = await fakeAlchemy({
			commands: {
				deploy: {
					steps: [
						// No stack.info event: the stack name comes from the hint the runner passed in, outside the log,
						// so only the supervisor's own field redaction can keep a secret out of it.
						logLine(`master ${MASTER}`),
						{
							chunks: [`master split: ${MASTER.slice(0, 4)}`, MASTER.slice(4, 12), `${MASTER.slice(12)}\n`],
							gapMs: 30,
						},
						{ bytes: `url ${encodeURIComponent(SERVICE)}\n`, gapMs: 1 },
						{ errBytes: `json ${JSON.stringify(QUOTED).slice(1, -1)}\n`, gapMs: 5 },
						changeLine(`FakeStack.Worker-${MASTER}`),
					],
				},
				state: { steps: [{ out: JSON.stringify({ url: "https://fake.example", key: { __redacted__: MASTER } }) }] },
			},
		});
		try {
			const code = await runSupervisor(runDir, {
				runDir,
				alchemyBin: project.bin,
				command: "deploy",
				folder: project.folder,
				config: "alchemy.run.ts",
				stage: "prod",
				stackHint: `FakeStack-${MASTER}`,
				env: buildCleanEnv(KEYS.envKeys),
				secretValues: SECRETS,
			});
			assert.equal(code, 0);
			const log = await readFile(join(runDir, "log.txt"), "utf8");
			const resultText = await readFile(join(runDir, "result.json"), "utf8");
			assert.ok(log.length > 0, "the log holds the run");
			assertGone(log, "log.txt");
			assertGone(resultText, "result.json");
			const result = JSON.parse(resultText);
			assert.equal(result.exitCode, 0);
			assert.equal(result.stack, "FakeStack-[REDACTED]", "the stack name is scrubbed too");
			assert.equal(result.summary, "+1 create");
			assert.equal(result.changes[0].fqn, "FakeStack.Worker-[REDACTED]");
			assert.equal(JSON.parse(result.outputs).url, "https://fake.example");
			assert.deepEqual(result.secretOutputs, ["key"]);
			const call = await project.lastCall();
			assert.ok(call !== undefined);
			assert.equal(call.homeName.startsWith("pi-alchemy-home-"), true);
			await assertDeleted(call.home);
		} finally {
			await project.remove();
		}
	});

	it("reports its own failure as a scrubbed result instead of leaving the run waiting", async () => {
		const runDir = await tempFolder("pi-alchemy-run-");
		const missing = join(runDir, "no-such-alchemy");
		const code = await runSupervisor(runDir, {
			runDir,
			alchemyBin: missing,
			command: "deploy",
			folder: runDir,
			config: "alchemy.run.ts",
			stage: "prod",
			stackHint: "FakeStack",
			env: buildCleanEnv(KEYS.envKeys),
			secretValues: SECRETS,
		});
		assert.notEqual(code, 0, "it fails as the run failed");
		const resultText = await readFile(join(runDir, "result.json"), "utf8");
		assertGone(resultText, "result.json");
		const result = JSON.parse(resultText);
		assert.equal(result.exitCode, 1);
		assert.match(result.error, /ENOENT|spawn/);
		assertGone(result.log + result.error, "the failed supervisor's log and error");
	});
});

describe("recoverRunningRuns", () => {
	it("finalizes a run whose result was written while the server was down", async () => {
		const connection = newConnection();
		const folder = await tempFolder("alchemy-recovered-");
		const runDir = await tempFolder("pi-alchemy-run-");
		await writeFile(join(runDir, "result.json"), JSON.stringify(CHILD_RESULT), "utf8");
		const row = await startRunRow({ connection, folder, stage: "prod", runDir, pid: await deadPid() });
		await recoverRunningRuns(store, BACKGROUND_CONTEXT, new Set());
		assert.deepEqual(await runningRows(connection), [], "the lock is released");
		const detail = await inRoot((ctx) => store.readRun({ connection, id: row.id }, ctx));
		assert.equal(detail.status, "succeeded");
		assert.equal(detail.summary, "+1 create");
		assert.equal(detail.log, "created FakeStack.Worker");
		const stack = await inRoot((ctx) => store.getStack({ connection, stack: "FakeStack", stage: "prod" }, ctx));
		assert.ok(stack !== null, "the stack row is written");
		assert.deepEqual(stack.secretOutputs, ["apiKey"]);
		assertGone(stack.outputs, "the stack's outputs");
		assert.equal(stack.lastRunId, row.id);
		assert.equal(existsSync(runDir), false, "and the run folder removed");
	});

	it("watches a run that is still running and finalizes it when it ends", async () => {
		const connection = newConnection();
		const folder = await tempFolder("alchemy-recovered-");
		const runDir = await tempFolder("pi-alchemy-run-");
		const writer = await spawnResultWriter(runDir, CHILD_RESULT, 500);
		const row = await startRunRow({ connection, folder, stage: "prod", runDir, pid: writer.pid });
		const watchers = new Set<Promise<unknown>>();
		await recoverRunningRuns(store, BACKGROUND_CONTEXT, watchers);
		assert.equal(watchers.size, 1, "the live run is watched");
		assert.deepEqual(
			(await runningRows(connection)).map((running) => running.id),
			[row.id],
			"and it is not taken for an orphan while it runs",
		);
		await Promise.all([...watchers]);
		assert.equal(watchers.size, 0, "the watcher ends with the run");
		const detail = await inRoot((ctx) => store.readRun({ connection, id: row.id }, ctx));
		assert.equal(detail.status, "succeeded");
		assert.equal(existsSync(runDir), false);
		assert.deepEqual(await runningRows(connection), []);
	});

	it("follows a run that attaches its pid after recovery began", async () => {
		const connection = newConnection();
		const folder = await tempFolder("alchemy-recovered-");
		const runDir = await tempFolder("pi-alchemy-run-");
		// A process that will never write a result: only a watcher that learns its pid can tell it died.
		const writer = await spawnResultWriter(runDir, CHILD_RESULT, 60_000);
		const row = await startRunRow({ connection, folder, stage: "prod", runDir });
		const watchers = new Set<Promise<unknown>>();
		await recoverRunningRuns(store, BACKGROUND_CONTEXT, watchers, { startupGraceMs: 60_000 });
		assert.equal(watchers.size, 1, "a run without a pid is watched, not failed");
		assert.deepEqual(
			(await runningRows(connection)).map((running) => running.id),
			[row.id],
		);
		await inRoot((ctx) => store.attachPid({ connection, id: row.id, pid: writer.pid }, ctx));
		writer.kill();
		await Promise.all([...watchers]);
		const detail = await inRoot((ctx) => store.readRun({ connection, id: row.id }, ctx));
		assert.equal(detail.status, "failed", "the pid attached later is followed, and its death seen");
		assert.match(detail.error, /ended unexpectedly/);
		assert.equal(existsSync(runDir), false);
	});

	it("fails a run that never attached a pid once its grace window passed", async () => {
		const connection = newConnection();
		const folder = await tempFolder("alchemy-recovered-");
		const runDir = await tempFolder("pi-alchemy-run-");
		await writeFile(join(runDir, "log.txt"), "spawned nothing", "utf8");
		const row = await startRunRow({ connection, folder, stage: "prod", runDir });
		await sleep(10, BACKGROUND_CONTEXT);
		await recoverRunningRuns(store, BACKGROUND_CONTEXT, new Set(), { startupGraceMs: 0 });
		const detail = await inRoot((ctx) => store.readRun({ connection, id: row.id }, ctx));
		assert.equal(detail.status, "failed");
		assert.match(detail.error, /ended unexpectedly/);
		assert.equal(detail.log, "spawned nothing");
		assert.equal(existsSync(runDir), false);
		assert.deepEqual(await runningRows(connection), [], "no lock outlives the run that never started");
	});

	it("fails a run whose process died without a result, keeping its partial log and the next run free", async () => {
		const project = await fakeAlchemy({ commands: { deploy: { steps: [logLine("second try")] } } });
		try {
			const connection = newConnection();
			const runDir = await tempFolder("pi-alchemy-run-");
			await writeFile(join(runDir, "log.txt"), "bootstrapped state\napplying Worker\n", "utf8");
			const row = await startRunRow({
				connection,
				folder: project.folder,
				stage: "prod",
				runDir,
				pid: await deadPid(),
			});
			await recoverRunningRuns(store, BACKGROUND_CONTEXT, new Set());
			const detail = await inRoot((ctx) => store.readRun({ connection, id: row.id }, ctx));
			assert.equal(detail.status, "failed");
			assert.match(detail.error, /ended unexpectedly/);
			assert.equal(detail.log, "bootstrapped state\napplying Worker", "the partial log is kept");
			assert.equal(existsSync(runDir), false);
			assert.deepEqual(await runningRows(connection), [], "the lock is released");
			const result = await inRoot((ctx) =>
				executeAlchemyRun({
					store,
					connection,
					command: "deploy",
					folder: project.folder,
					stage: "prod",
					who: "test",
					keys: KEYS,
					ctx,
				}),
			);
			assert.equal(result.status, "succeeded", "a run after the crash gets the lock");
		} finally {
			await project.remove();
		}
	});

	it("fails a run whose result file is not a result", async () => {
		const connection = newConnection();
		const folder = await tempFolder("alchemy-recovered-");
		const runDir = await tempFolder("pi-alchemy-run-");
		await writeFile(join(runDir, "result.json"), JSON.stringify({ resources: "not a list" }), "utf8");
		const row = await startRunRow({ connection, folder, stage: "prod", runDir, pid: await deadPid() });
		await recoverRunningRuns(store, BACKGROUND_CONTEXT, new Set());
		const detail = await inRoot((ctx) => store.readRun({ connection, id: row.id }, ctx));
		assert.equal(detail.status, "failed");
		assert.match(detail.error, /ended unexpectedly/);
		assert.deepEqual(await runningRows(connection), []);
	});
});

describe("readStackSecretOutput", () => {
	it("reads a top-level, a nested and a redacted output from a clean environment", async () => {
		const project = await fakeAlchemy({
			commands: {
				state: {
					steps: [
						{
							out: `bootstrap: reading state\n${JSON.stringify({
								boatKey: MASTER,
								boat: { key: { __redacted__: SERVICE } },
								port: 8080,
							})}`,
						},
					],
				},
			},
		});
		process.env.FAKE_HOST_SECRET = "host-only";
		try {
			const read = (output: string) =>
				readStackSecretOutput({
					folder: project.folder,
					config: "alchemy.run.ts",
					stack: "FakeStack",
					stage: "prod",
					output,
					keys: KEYS,
				});
			assert.equal(await read("boatKey"), MASTER);
			assert.equal(await read("boat.key"), SERVICE);
			await assert.rejects(read("port"), /is not a string/);
			await assert.rejects(read("missing.key"), /was not found/);
			const calls = await project.calls();
			assert.equal(calls.length, 4);
			for (const call of calls) {
				assert.deepEqual(call.argv, [
					"state",
					"read",
					"FakeStack/prod/output",
					"--reveal",
					"--no-input",
					"--log-level",
					"none",
				]);
				assert.equal(call.cwd, project.folder);
				assert.equal(call.env.FAKE_HOST_SECRET, undefined, "no variable of the host reaches the read");
				assert.equal(call.env.FAKE_MASTER_KEY, MASTER);
				assert.equal(call.homeName.startsWith("pi-alchemy-secret-home-"), true, "a home of the read's own");
				assert.equal(existsSync(call.home), false, "and deleted before the call answered");
			}
		} finally {
			delete process.env.FAKE_HOST_SECRET;
			await project.remove();
		}
	});

	it("scrubs a secret a failed read printed on stderr", async () => {
		const project = await fakeAlchemy({
			commands: {
				state: {
					steps: [
						{
							err: `error: could not read ${MASTER} and ${encodeURIComponent(SERVICE)} and ${JSON.stringify(QUOTED).slice(1, -1)}\n`,
						},
					],
					exitCode: 1,
				},
			},
		});
		try {
			await assert.rejects(
				readStackSecretOutput({
					folder: project.folder,
					config: "alchemy.run.ts",
					stack: "FakeStack",
					stage: "prod",
					output: "boatKey",
					keys: KEYS,
				}),
				(error: unknown) => {
					assert.ok(error instanceof Error);
					assert.match(error.message, /could not read outputs for FakeStack \(prod\)/);
					assertGone(error.message, "the refusal");
					assert.ok(error.message.includes("[REDACTED]"));
					return true;
				},
			);
		} finally {
			await project.remove();
		}
	});

	it("refuses outputs that are not JSON", async () => {
		const project = await fakeAlchemy({ fallback: { steps: [{ out: "no json here at all\n" }] } });
		try {
			await assert.rejects(
				readStackSecretOutput({
					folder: project.folder,
					config: "alchemy.run.ts",
					stack: "FakeStack",
					stage: "prod",
					output: "boatKey",
					keys: KEYS,
				}),
				/were not valid JSON/,
			);
		} finally {
			await project.remove();
		}
	});
});
