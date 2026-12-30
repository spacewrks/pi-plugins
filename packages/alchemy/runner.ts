// Server-side Alchemy runner: finds a folder's own `alchemy` binary, builds a clean environment containing only the
// plugin's keys, enforces one run at a time per stack+stage through `AlchemyStore`, spawns `runner-supervisor.ts`
// detached so runs survive plugin reloads and Pi restarts, recovers in-flight runs on startup, and reads single secret
// outputs on demand for `StackSecrets`.
//
// Three rules this file keeps:
// - Nothing of the host's environment reaches Alchemy: only PATH, TMPDIR, LANG, ALCHEMY_NO_TUI, ALCHEMY_PLAIN,
//   NO_COLOR and the stack's own keys, plus an isolated HOME the supervisor makes and deletes.
// - No secret reaches disk or a person: the supervisor scrubs every byte of stdout/stderr before writing it, and every
//   message made here (a failed spawn, a failed state read) passes the same needles first.
// - A detached child is never killed. A caller that goes away (a cancel, a plugin reload) loses only its wait: the child
//   runs on, and the run row is finished by a background watcher or by the next `recoverRunningRuns`.

import { type ChildProcess, spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
	BACKGROUND_CONTEXT,
	type Context,
	type EpochMs,
	invalid,
	type Reference,
	sleep,
} from "@earendil-works/pi-roam/v1";
import type { ConnectionId, PlannedChange, ResourceSummary, RunCommand, RunId, RunResult } from "./contract.ts";
import { messages } from "./messages.ts";
import { buildNeedles, redactText } from "./redact.ts";
import { SUPERVISOR_SCRIPT } from "./runner-supervisor.ts";
import type { AlchemyStore, RunningRow } from "./store.ts";

const DEFAULT_CONFIG = "alchemy.run.ts";
const POLL_MS = 150;
const RUN_DIR_PREFIX = join(tmpdir(), "pi-alchemy-run-");
const SECRET_HOME_PREFIX = "pi-alchemy-secret-home-";

/**
 * How long a `running` row without a `pid` may be trusted. A run acquires its row and attaches the detached pid a
 * moment later; a process that dies in between leaves a row nobody will ever attach a pid to. Until this window has
 * passed, a second run must not steal such a row's lock; after it, the row is an orphan.
 */
export const STARTUP_GRACE_MS = 15_000;

/** The lifecycle actions Alchemy reports for a resource. */
const CHANGE_ACTIONS: ReadonlySet<string> = new Set([
	"create",
	"update",
	"adopted",
	"replace",
	"delete",
	"orphaned",
	"noop",
]);

export type KeyBundle = {
	/** Master keys from `/` plus service keys from `/services`, plus `INFISICAL_TOKEN`. */
	readonly envKeys: Readonly<Record<string, string>>;
	/** Every sensitive string to scrub from all output (keys, service keys, tokens, clientSecret). */
	readonly secretValues: readonly string[];
};

/** Windows a caller may set for itself: how long a run row without a pid is trusted (a test shrinks it). */
export type RunOptions = {
	readonly startupGraceMs?: number;
};

type ChildResult = {
	exitCode: number | null;
	signal: string | null;
	finishedAt: number;
	stack: string;
	summary: string;
	changes: PlannedChange[];
	resources: ResourceSummary[];
	outputs: string;
	secretOutputs: string[];
	log: string;
	error: string;
};

/** What a run row needs to be finalized, as `acquireRun` and `listRunning` give it. */
type RunRow = {
	connection: ConnectionId;
	id: RunId;
	command: RunCommand;
	folder: string;
	config: string;
	stack: string;
	stage: string;
	startedAt: EpochMs;
	pid?: number;
	runDir?: string;
};

/** The variables a stack's own keys may never replace, whatever names Infisical holds. */
const CLEAN_ENV_FIXED = {
	LANG: "C.UTF-8",
	ALCHEMY_NO_TUI: "1",
	ALCHEMY_PLAIN: "1",
	NO_COLOR: "1",
} as const;

/** Builds a minimal clean environment for Alchemy, inheriting no arbitrary host secrets. */
export function buildCleanEnv(envKeys: Readonly<Record<string, string>>): Record<string, string> {
	const nodeDir = dirname(process.execPath);
	const bunDir = join(homedir(), ".bun", "bin");
	const pathParts = [nodeDir, bunDir, "/usr/local/bin", "/usr/bin", "/bin"];
	return {
		// The stack's keys first, so a master key named PATH or NO_COLOR never breaks the clean environment.
		...envKeys,
		PATH: [...new Set(pathParts)].join(":"),
		TMPDIR: tmpdir(),
		...CLEAN_ENV_FIXED,
	};
}

/** Validates and resolves `folder` and `config` (refusing path traversal outside `folder`). */
export async function resolveTarget(
	folder: string,
	config?: string,
): Promise<{ folder: string; config: string; entrypoint: string; lockKey: string }> {
	if (!isAbsolute(folder) || folder.includes("\0")) {
		throw invalid("args", `alchemy: folder must be an absolute path: ${folder}`);
	}
	let resolvedFolder: string;
	try {
		resolvedFolder = await realpath(folder);
	} catch {
		throw invalid("args", `alchemy: folder does not exist: ${folder}`);
	}
	const cfg = config === undefined || config.trim() === "" ? DEFAULT_CONFIG : config.trim();
	if (cfg.includes("\0") || isAbsolute(cfg)) {
		throw invalid("args", `alchemy: config must be a relative path inside the folder: ${cfg}`);
	}
	const entrypoint = resolve(resolvedFolder, cfg);
	if (!entrypoint.startsWith(`${resolvedFolder}/`) && entrypoint !== resolvedFolder) {
		throw invalid("args", `alchemy: config must stay inside folder: ${cfg}`);
	}
	try {
		await access(entrypoint, constants.R_OK);
	} catch {
		throw invalid("args", `alchemy: stack file '${cfg}' does not exist in '${resolvedFolder}'`);
	}
	return { folder: resolvedFolder, config: cfg, entrypoint, lockKey: JSON.stringify([resolvedFolder, cfg]) };
}

/** Finds the folder's own `node_modules/.bin/alchemy` executable (walking up parent dirs for monorepos). */
export async function findAlchemyBin(folder: string): Promise<string> {
	let current = folder;
	for (let depth = 0; depth < 10; depth++) {
		const candidate = join(current, "node_modules", ".bin", "alchemy");
		try {
			await access(candidate, constants.X_OK);
			return candidate;
		} catch {
			const parent = dirname(current);
			if (parent === current) break;
			current = parent;
		}
	}
	throw invalid(
		"args",
		`alchemy: no executable found at '${join(folder, "node_modules", ".bin", "alchemy")}'. Install dependencies (bun install or npm install) in that folder first.`,
	);
}

/** Extracts the stack name statically from an `alchemy.run.ts` entrypoint when present. */
export async function detectStackName(entrypoint: string): Promise<string> {
	try {
		const source = await readFile(entrypoint, "utf8");
		// Matches Alchemy.Stack("MyApp", ...) or Stack("MyApp", ...) or Stack.make("MyApp", ...)
		const match = source.match(/\bStack(?:\.make)?\s*\(\s*["'`]([^"'`\r\n]+)["'`]/);
		if (match?.[1] !== undefined) return match[1].trim();
	} catch {
		// Fall through to empty hint; the supervisor or state can fill it in.
	}
	return "";
}

/** Whether OS process `pid` is still alive. */
export function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		// EPERM means the process exists even if we cannot signal it.
		return code === "EPERM";
	}
}

/** Throws the caller's cancellation reason when the caller was cancelled before the work started. */
function throwIfAborted(ctx: Context): void {
	const signal = ctx.abortSignal;
	if (signal?.aborted === true) throw signal.reason;
}

/** Whether `row` is a run nobody will finish: its process is gone, or it never got a pid within the grace window. */
function isAbandoned(row: { pid?: number; startedAt: EpochMs }, graceMs: number): boolean {
	if (row.pid !== undefined) return !isProcessAlive(row.pid);
	return Date.now() - row.startedAt > graceMs;
}

/** `value` as a string, or `fallback` when it is not one. */
function text(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value : fallback;
}

/** `value` as one planned change, or `undefined` when it is not one (a corrupted or foreign `result.json`). */
function plannedChange(value: unknown): PlannedChange | undefined {
	if (value === null || typeof value !== "object") return undefined;
	const change = value as Record<string, unknown>;
	const action = text(change.action);
	if (!CHANGE_ACTIONS.has(action)) return undefined;
	const fqn = text(change.fqn);
	if (fqn === "") return undefined;
	return {
		fqn,
		logicalId: text(change.logicalId, fqn),
		resourceType: text(change.resourceType),
		action: action as PlannedChange["action"],
	};
}

/** `value` as one deployed resource summary, or `undefined` when it is not one. */
function resourceSummary(value: unknown): ResourceSummary | undefined {
	if (value === null || typeof value !== "object") return undefined;
	const resource = value as Record<string, unknown>;
	const fqn = text(resource.fqn);
	if (fqn === "") return undefined;
	return { fqn, logicalId: text(resource.logicalId, fqn), resourceType: text(resource.resourceType) };
}

/**
 * A `result.json` read back as a well-formed result, or `undefined` when it is not one (not written yet, half written, or
 * written by something else). Every field is defaulted, so a supervisor of an older shape still finalizes its run.
 */
export function normalizeChildResult(raw: unknown): ChildResult | undefined {
	if (raw === null || typeof raw !== "object") return undefined;
	const result = raw as Record<string, unknown>;
	const exitCode = result.exitCode;
	if (exitCode !== null && typeof exitCode !== "number") return undefined;
	const changes: PlannedChange[] = [];
	if (Array.isArray(result.changes)) {
		for (const value of result.changes) {
			const change = plannedChange(value);
			if (change !== undefined) changes.push(change);
		}
	}
	const resources: ResourceSummary[] = [];
	if (Array.isArray(result.resources)) {
		for (const value of result.resources) {
			const resource = resourceSummary(value);
			if (resource !== undefined) resources.push(resource);
		}
	}
	return {
		exitCode: exitCode === null ? null : Math.trunc(exitCode as number),
		signal: typeof result.signal === "string" ? result.signal : null,
		finishedAt:
			typeof result.finishedAt === "number" && Number.isFinite(result.finishedAt) ? result.finishedAt : Date.now(),
		stack: text(result.stack),
		summary: text(result.summary),
		changes,
		resources,
		outputs: typeof result.outputs === "string" ? result.outputs : "{}",
		secretOutputs: Array.isArray(result.secretOutputs)
			? result.secretOutputs.filter((value): value is string => typeof value === "string")
			: [],
		log: text(result.log),
		error: text(result.error),
	};
}

/** Reads `result.json` from `runDir`, returning `undefined` while not yet written (or not yet whole). */
async function readChildResult(runDir: string): Promise<ChildResult | undefined> {
	try {
		const raw = await readFile(join(runDir, "result.json"), "utf8");
		return normalizeChildResult(JSON.parse(raw));
	} catch {
		return undefined;
	}
}

/** Reads partial cleaned `log.txt` if a run crashed without writing `result.json`. */
async function readPartialLog(runDir: string): Promise<string> {
	try {
		return (await readFile(join(runDir, "log.txt"), "utf8")).trim();
	} catch {
		return "";
	}
}

/** The run as the store has it: what a finalizer that lost a race answers. */
async function finishedResult(store: Reference<typeof AlchemyStore>, row: RunRow, ctx: Context): Promise<RunResult> {
	const detail = await store.readRun({ connection: row.connection, id: row.id }, ctx).catch(() => undefined);
	return {
		runId: row.id,
		command: detail?.command ?? row.command,
		stack: detail?.stack ?? row.stack,
		stage: detail?.stage ?? row.stage,
		status: detail?.status === "succeeded" ? "succeeded" : "failed",
		summary: detail?.summary ?? "",
		changes: detail?.changes ?? [],
		outputs: "{}",
		secretOutputs: [],
		log: detail?.log ?? "",
		error: detail?.error ?? "",
	};
}

/** Applies a completed `ChildResult` to `AlchemyStore` (updating `Runs` and `Stacks`) and cleans up `runDir`. */
async function finalizeRun(
	store: Reference<typeof AlchemyStore>,
	row: RunRow,
	result: ChildResult,
	ctx: Context,
): Promise<RunResult> {
	const succeeded = result.exitCode === 0 && result.signal === null;
	const status = succeeded ? "succeeded" : "failed";
	const stack = result.stack || row.stack;

	const committed = await store.finishRun(
		{
			connection: row.connection,
			id: row.id,
			status,
			stack,
			summary: result.summary,
			changes: result.changes,
			log: result.log,
			error: result.error,
			finishedAt: result.finishedAt as EpochMs,
		},
		ctx,
	);
	// A second watcher (a recovery beside the run's own, a caller that stayed after a reload) finished this run
	// already: its answer stands, and its upgrade or removal of the stack row must not be repeated or undone.
	if (!committed) return finishedResult(store, row, ctx);

	if (succeeded && stack !== "") {
		if (row.command === "deploy") {
			await store.upsertStack(
				{
					connection: row.connection,
					stack,
					stage: row.stage,
					folder: row.folder,
					config: row.config,
					outputs: result.outputs,
					secretOutputs: result.secretOutputs,
					resources: result.resources,
					lastRunId: row.id,
				},
				ctx,
			);
		} else if (row.command === "destroy") {
			await store.deleteStack({ connection: row.connection, stack, stage: row.stage }, ctx);
		}
	}

	if (row.runDir !== undefined) {
		await rm(row.runDir, { recursive: true, force: true }).catch(() => {});
	}

	return {
		runId: row.id,
		command: row.command,
		stack,
		stage: row.stage,
		status,
		summary: result.summary,
		changes: result.changes,
		outputs: result.outputs,
		secretOutputs: result.secretOutputs,
		log: result.log,
		error: result.error,
	};
}

/** Marks a crashed/orphaned run whose PID is dead and wrote no `result.json` as failed and releases its lock. */
async function finalizeOrphan(store: Reference<typeof AlchemyStore>, row: RunRow, ctx: Context): Promise<RunResult> {
	const partialLog = row.runDir === undefined ? "" : await readPartialLog(row.runDir);
	const error = "Run process ended unexpectedly before completing (interrupted or crashed).";
	const result: ChildResult = {
		exitCode: 1,
		signal: null,
		finishedAt: Date.now(),
		stack: row.stack,
		summary: "Interrupted",
		changes: [],
		resources: [],
		outputs: "{}",
		secretOutputs: [],
		log: partialLog,
		error,
	};
	return finalizeRun(store, row, result, ctx);
}

/**
 * Polls a detached run until `result.json` appears or its process is gone, then finalizes it in `AlchemyStore`. A row
 * without a pid yet is trusted through `graceMs` (its spawner may still attach one) and is an orphan after that. Never
 * kills anything: the child outlives this wait, however it ends.
 */
async function waitForDetachedRun(
	store: Reference<typeof AlchemyStore>,
	row: RunRow,
	ctx: Context,
	graceMs: number,
): Promise<RunResult> {
	const runDir = row.runDir;
	if (runDir === undefined) return finalizeOrphan(store, row, ctx);
	let pid = row.pid;
	let startedAt = row.startedAt;
	while (true) {
		const result = await readChildResult(runDir);
		if (result !== undefined) return finalizeRun(store, row, result, ctx);
		if (pid !== undefined) {
			if (!isProcessAlive(pid)) {
				// Give the filesystem one tick to finish renaming result.json if the child just exited.
				await sleep(50, ctx);
				const late = await readChildResult(runDir);
				if (late !== undefined) return finalizeRun(store, row, late, ctx);
				return finalizeOrphan(store, row, ctx);
			}
		} else {
			// No pid yet: its spawner is between `acquireRun` and `attachPid`, or died there. Pick up a pid attached
			// meanwhile rather than treating the row as a dead orphan.
			const running = await store.getRunning({ connection: row.connection, id: row.id }, ctx);
			if (running === null) return finishedResult(store, row, ctx);
			pid = running.pid;
			startedAt = running.startedAt;
			if (pid === undefined && Date.now() - startedAt > graceMs) return finalizeOrphan(store, row, ctx);
		}
		await sleep(POLL_MS, ctx);
	}
}

/** Watchers of runs whose caller went away, kept referenced until they settle. */
const backgroundWatchers = new Set<Promise<unknown>>();

/** Watches a run whose caller is gone (a cancel, a reload) without that caller's cancellation. */
function watchInBackground(store: Reference<typeof AlchemyStore>, row: RunRow, graceMs: number): void {
	const watcher: Promise<unknown> = waitForDetachedRun(store, row, BACKGROUND_CONTEXT, graceMs)
		.catch(() => undefined)
		.finally(() => {
			backgroundWatchers.delete(watcher);
		});
	backgroundWatchers.add(watcher);
}

/** Waits for every watcher of a run whose caller went away, until each settled (a test awaits them; the plugin need not). */
export async function settleBackgroundWatchers(): Promise<void> {
	while (backgroundWatchers.size > 0) await Promise.all([...backgroundWatchers]);
}

/** The refusal of a run whose `(folder, config, stage)` another run still holds. */
function alreadyRunning(active: RunningRow | undefined, folder: string, stage: string): Error {
	const run =
		active === undefined
			? "a run"
			: `a ${active.command} run (${active.id}) started at ${new Date(active.startedAt).toISOString()}`;
	return invalid("args", `alchemy: ${run} is already in progress for ${folder} (${stage})`, {
		message: messages.message("alreadyRunning"),
	});
}

/**
 * Runs `plan`, `deploy`, or `destroy` for a folder and stage via a detached supervisor process.
 * Enforces one active run per `(folder, config, stage)` lock key; finishes any run that already ended or died before
 * rejecting a genuine conflict. A caller that goes away does not kill the child: the run keeps going and is finalized by
 * a background watcher (or, if this facet ends too, by `recoverRunningRuns` after the reload).
 */
export async function executeAlchemyRun(args: {
	store: Reference<typeof AlchemyStore>;
	connection: ConnectionId;
	command: RunCommand;
	folder: string;
	config?: string;
	stage: string;
	who: string;
	keys: KeyBundle;
	ctx: Context;
	startupGraceMs?: number;
}): Promise<RunResult> {
	const graceMs = args.startupGraceMs ?? STARTUP_GRACE_MS;
	throwIfAborted(args.ctx);
	const target = await resolveTarget(args.folder, args.config);
	const alchemyBin = await findAlchemyBin(target.folder);
	const stackHint = await detectStackName(target.entrypoint);
	const lockKey = JSON.stringify([target.folder, target.config, args.stage]);
	const runDir = await mkdtemp(RUN_DIR_PREFIX);
	const acquire = () =>
		args.store.acquireRun(
			{
				connection: args.connection,
				command: args.command,
				folder: target.folder,
				config: target.config,
				stack: stackHint,
				stage: args.stage,
				who: args.who,
				lockKey,
				runDir,
			},
			args.ctx,
		);

	let acquired: Awaited<ReturnType<typeof acquire>>;
	try {
		acquired = await acquire();
	} catch (error) {
		await rm(runDir, { recursive: true, force: true }).catch(() => {});
		throw error;
	}

	// The lock is held by another run: if that run actually finished or died, finish it and take the lock; otherwise
	// refuse with the run that holds it.
	if (!acquired.acquired) {
		const active = acquired.active;
		if (active === undefined) {
			await rm(runDir, { recursive: true, force: true }).catch(() => {});
			throw alreadyRunning(undefined, target.folder, args.stage);
		}
		const finished = active.runDir === undefined ? undefined : await readChildResult(active.runDir);
		if (finished !== undefined) {
			await finalizeRun(args.store, active, finished, args.ctx);
		} else if (isAbandoned(active, graceMs)) {
			await finalizeOrphan(args.store, active, args.ctx);
		} else {
			await rm(runDir, { recursive: true, force: true }).catch(() => {});
			throw alreadyRunning(active, target.folder, args.stage);
		}
		acquired = await acquire();
	}

	if (!acquired.acquired || acquired.id === undefined) {
		await rm(runDir, { recursive: true, force: true }).catch(() => {});
		throw alreadyRunning(acquired.active, target.folder, args.stage);
	}

	const runId = acquired.id;
	const row: RunRow = {
		connection: args.connection,
		id: runId,
		command: args.command,
		folder: target.folder,
		config: target.config,
		stack: stackHint,
		stage: args.stage,
		startedAt: (acquired.startedAt ?? Date.now()) as EpochMs,
		runDir,
	};
	const cleanEnv = buildCleanEnv(args.keys.envKeys);
	const needles = buildNeedles(args.keys.secretValues);

	let pid: number;
	try {
		const supervisorPath = join(runDir, "supervisor.mjs");
		await writeFile(supervisorPath, SUPERVISOR_SCRIPT, { encoding: "utf8", mode: 0o600 });
		const child = spawn(process.execPath, [supervisorPath], {
			detached: true,
			stdio: ["pipe", "ignore", "ignore"],
			// Nothing of this process's environment but the two paths the supervisor needs: no HOME (it makes its own),
			// no NODE_OPTIONS, no host secrets. The keys travel over stdin, to the child that must reach Alchemy.
			env: {
				PATH: cleanEnv.PATH,
				TMPDIR: cleanEnv.TMPDIR,
			},
		});
		if (child.pid === undefined) throw new Error("failed to start runner supervisor");
		pid = child.pid;
		child.stdin.end(
			JSON.stringify({
				runDir,
				alchemyBin,
				command: args.command,
				folder: target.folder,
				config: target.config,
				stage: args.stage,
				stackHint,
				env: cleanEnv,
				secretValues: [...args.keys.secretValues],
			}),
		);
		child.unref();
	} catch (error) {
		const msg = redactText(error instanceof Error ? error.message : String(error), needles);
		await args.store.finishRun(
			{
				connection: args.connection,
				id: runId,
				status: "failed",
				stack: stackHint,
				summary: "Failed to start",
				changes: [],
				log: "",
				error: msg,
			},
			args.ctx,
		);
		await rm(runDir, { recursive: true, force: true }).catch(() => {});
		throw invalid("args", `alchemy: failed to start runner: ${msg}`);
	}

	await args.store.attachPid({ connection: args.connection, id: runId, pid }, args.ctx);

	try {
		return await waitForDetachedRun(args.store, { ...row, pid }, args.ctx, graceMs);
	} catch (error) {
		if (args.ctx.abortSignal?.aborted !== true) throw error;
		// The caller went away (a person cancelled, the plugin is reloading). The detached child is not killed and
		// still records its run: watch it without the caller's cancellation. Should this facet end first, the row
		// stays `running` with its pid and `recoverRunningRuns` finishes it after the reload.
		watchInBackground(args.store, { ...row, pid }, graceMs);
		throw error;
	}
}

/**
 * Recovers any runs left in `running` state after a plugin reload or Pi restart:
 * - Already finished (`result.json` present) -> finalized immediately.
 * - Process alive -> watched in background until completion.
 * - No pid yet and still inside the grace window -> watched (its spawner may attach one, or it is an orphan next tick).
 * - Process gone with no `result.json` -> marked failed and lock released.
 *
 * `ctx` must outlive this call (`self.open`'s native context does): the watchers it starts run on it and end with it.
 */
export async function recoverRunningRuns(
	store: Reference<typeof AlchemyStore>,
	ctx: Context,
	watchers: Set<Promise<unknown>>,
	options: RunOptions = {},
): Promise<void> {
	const graceMs = options.startupGraceMs ?? STARTUP_GRACE_MS;
	const running = await store.listRunning({}, ctx);
	for (const row of running) {
		const finished = row.runDir === undefined ? undefined : await readChildResult(row.runDir);
		if (finished !== undefined) {
			await finalizeRun(store, row, finished, ctx);
			continue;
		}
		if (isAbandoned(row, graceMs)) {
			await finalizeOrphan(store, row, ctx);
			continue;
		}
		// The watcher lives as long as `ctx` does, which must outlive this call (Pi's server passes a native's, aborted
		// when the plugin reloads): a reload then stops the watch and the next recovery picks the row up.
		let watcher: Promise<unknown>;
		watcher = waitForDetachedRun(store, row, ctx, graceMs)
			.catch(() => {})
			.finally(() => {
				watchers.delete(watcher);
			});
		watchers.add(watcher);
	}
}

/**
 * Server-only: reads one secret output of a deployed stack by running `alchemy state read <stack>/<stage>/output --reveal`
 * in an isolated clean environment. Never logs or stores the value; error messages are redacted.
 */
export async function readStackSecretOutput(args: {
	folder: string;
	config: string;
	stack: string;
	stage: string;
	output: string;
	keys: KeyBundle;
}): Promise<string> {
	const target = await resolveTarget(args.folder, args.config);
	const alchemyBin = await findAlchemyBin(target.folder);
	const tempHome = await mkdtemp(join(tmpdir(), SECRET_HOME_PREFIX));
	const needles = buildNeedles(args.keys.secretValues);

	try {
		const env: Record<string, string> = {
			...buildCleanEnv(args.keys.envKeys),
			HOME: tempHome,
			USERPROFILE: tempHome,
			XDG_CONFIG_HOME: join(tempHome, ".config"),
			XDG_CACHE_HOME: join(tempHome, ".cache"),
		};
		const cliArgs = [
			"state",
			"read",
			`${args.stack}/${args.stage}/output`,
			"--reveal",
			"--no-input",
			"--log-level",
			"none",
		];
		if (target.config !== DEFAULT_CONFIG) cliArgs.push("--config", target.config);

		const { exitCode, stdout, stderr } = await new Promise<{
			exitCode: number | null;
			stdout: string;
			stderr: string;
		}>((resolvePromise) => {
			let child: ChildProcess;
			try {
				child = spawn(alchemyBin, cliArgs, {
					cwd: target.folder,
					env,
					stdio: ["ignore", "pipe", "pipe"],
				});
			} catch (error) {
				// A spawn that throws (an unusable path) repeats the path in its message: scrub it like any other output.
				const message = error instanceof Error ? error.message : String(error);
				resolvePromise({ exitCode: 1, stdout: "", stderr: redactText(message, needles) });
				return;
			}
			let out = "";
			let err = "";
			child.stdout?.setEncoding("utf8");
			child.stderr?.setEncoding("utf8");
			child.stdout?.on("data", (chunk: string) => {
				out += chunk;
			});
			child.stderr?.on("data", (chunk: string) => {
				err += chunk;
			});
			child.on("error", (error) => resolvePromise({ exitCode: 1, stdout: out, stderr: error.message }));
			child.on("close", (code) => resolvePromise({ exitCode: code, stdout: out, stderr: err }));
		});

		if (exitCode !== 0) {
			// Stderr of a failed read can repeat a key's value (an auth refusal quotes its token): scrub before it travels.
			const cleanErr = redactText(stderr.trim(), needles).slice(0, 500);
			throw invalid("args", `alchemy: could not read outputs for ${args.stack} (${args.stage}): ${cleanErr}`);
		}

		const parsed = extractJsonPayload(stdout);
		if (parsed === undefined) {
			throw invalid("args", `alchemy: outputs for ${args.stack} (${args.stage}) were not valid JSON`);
		}

		const resolved = lookupOutputPath(parsed, args.output);
		if (resolved === undefined) {
			throw invalid("args", `alchemy: output '${args.output}' was not found in ${args.stack} (${args.stage})`);
		}
		if (typeof resolved === "string") return resolved;
		throw invalid("args", `alchemy: output '${args.output}' in ${args.stack} (${args.stage}) is not a string`);
	} finally {
		await rm(tempHome, { recursive: true, force: true }).catch(() => {});
	}
}

/** Parses JSON from `alchemy state read` stdout, skipping any leading non-JSON log lines if present. */
function extractJsonPayload(text: string): unknown {
	const trimmed = text.trim();
	if (trimmed.length === 0) return undefined;
	try {
		return JSON.parse(trimmed);
	} catch {
		const lines = trimmed.split(/\r?\n/);
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i]!.trim();
			if (line.startsWith("{") || line.startsWith("[")) {
				try {
					return JSON.parse(lines.slice(i).join("\n"));
				} catch {
					// Continue scanning.
				}
			}
		}
		return undefined;
	}
}

/** Looks up `path` (e.g. `"boatKey"` or `"boat.key"`) in an Alchemy state output JSON object, unwrapping `__redacted__`. */
function lookupOutputPath(root: unknown, path: string): unknown {
	const parts = path.split(".").filter((p) => p.length > 0);
	let current: unknown = root;
	for (const part of parts) {
		if (current === null || typeof current !== "object" || !(part in current)) return undefined;
		current = (current as Record<string, unknown>)[part];
	}
	if (current !== null && typeof current === "object" && "__redacted__" in current) {
		return (current as Record<string, unknown>).__redacted__;
	}
	return current;
}
