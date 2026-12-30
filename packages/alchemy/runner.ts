// Server-side Alchemy runner: finds a folder's own `alchemy` binary, builds a clean environment containing only the
// plugin's keys, enforces one run at a time per stack+stage through `AlchemyStore`, spawns `runner-child.ts` detached
// so runs survive plugin reloads and Pi restarts, recovers in-flight runs on startup, and reads single secret outputs
// on demand for `StackSecrets`.

import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { type Context, type EpochMs, invalid, type Reference, sleep } from "@earendil-works/pi-roam/v1";
import type { ConnectionId, PlannedChange, ResourceSummary, RunCommand, RunId, RunResult } from "./contract.ts";
import { messages } from "./messages.ts";
import { buildNeedles, redactText } from "./redact.ts";
import { SUPERVISOR_SCRIPT } from "./runner-supervisor.ts";
import type { AlchemyStore, RunningRow } from "./store.ts";

const DEFAULT_CONFIG = "alchemy.run.ts";
const POLL_MS = 150;
const RUN_DIR_PREFIX = join(tmpdir(), "pi-alchemy-run-");

export type KeyBundle = {
	/** Master keys from `/` plus service keys from `/services`, plus `INFISICAL_TOKEN`. */
	readonly envKeys: Readonly<Record<string, string>>;
	/** Every sensitive string to scrub from all output (keys, service keys, tokens, clientSecret). */
	readonly secretValues: readonly string[];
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

/** Builds a minimal clean environment for Alchemy, inheriting no arbitrary host secrets. */
export function buildCleanEnv(envKeys: Readonly<Record<string, string>>): Record<string, string> {
	const nodeDir = dirname(process.execPath);
	const bunDir = join(homedir(), ".bun", "bin");
	const pathParts = [nodeDir, bunDir, "/usr/local/bin", "/usr/bin", "/bin"];
	return {
		PATH: [...new Set(pathParts)].join(":"),
		TMPDIR: tmpdir(),
		LANG: "C.UTF-8",
		ALCHEMY_NO_TUI: "1",
		ALCHEMY_PLAIN: "1",
		NO_COLOR: "1",
		...envKeys,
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
		// Fall through to empty hint; runner-child or state can fill it in.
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

/** Reads `result.json` from `runDir`, returning `undefined` while not yet written. */
async function readChildResult(runDir: string): Promise<ChildResult | undefined> {
	try {
		const raw = await readFile(join(runDir, "result.json"), "utf8");
		return JSON.parse(raw) as ChildResult;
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

/** Applies a completed `ChildResult` to `AlchemyStore` (updating `Runs` and `Stacks`) and cleans up `runDir`. */
async function finalizeRun(
	store: Reference<typeof AlchemyStore>,
	row: {
		connection: ConnectionId;
		id: RunId;
		command: RunCommand;
		folder: string;
		config: string;
		stack: string;
		stage: string;
		runDir?: string;
	},
	result: ChildResult,
	ctx: Context,
): Promise<RunResult> {
	const succeeded = result.exitCode === 0 && result.signal === null;
	const status = succeeded ? "succeeded" : "failed";
	const stack = result.stack || row.stack;

	await store.finishRun(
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
async function finalizeOrphan(
	store: Reference<typeof AlchemyStore>,
	row: RunningRow,
	ctx: Context,
): Promise<RunResult> {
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

/** Polls a detached run until `result.json` appears or its PID exits, then finalizes it in `AlchemyStore`. */
async function waitForDetachedRun(
	store: Reference<typeof AlchemyStore>,
	row: RunningRow,
	ctx: Context,
): Promise<RunResult> {
	const runDir = row.runDir;
	if (runDir === undefined) return finalizeOrphan(store, row, ctx);

	while (true) {
		const result = await readChildResult(runDir);
		if (result !== undefined) return finalizeRun(store, row, result, ctx);
		if (row.pid !== undefined && !isProcessAlive(row.pid)) {
			// Give the filesystem one tick to finish renaming result.json if the child just exited.
			await sleep(50, ctx);
			const late = await readChildResult(runDir);
			if (late !== undefined) return finalizeRun(store, row, late, ctx);
			return finalizeOrphan(store, row, ctx);
		}
		await sleep(POLL_MS, ctx);
	}
}

/**
 * Runs `plan`, `deploy`, or `destroy` for a folder and stage via a detached supervisor process.
 * Enforces one active run per `(folder, config, stage)` lock key; recovers any stale lock left by a crashed process
 * before rejecting a genuine conflict.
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
}): Promise<RunResult> {
	const target = await resolveTarget(args.folder, args.config);
	const alchemyBin = await findAlchemyBin(target.folder);
	const stackHint = await detectStackName(target.entrypoint);
	const lockKey = JSON.stringify([target.folder, target.config, args.stage]);
	const runDir = await mkdtemp(RUN_DIR_PREFIX);

	let acquired = await args.store.acquireRun(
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

	// If another run holds the lock, check if it actually already finished or died before rejecting.
	if (!acquired.acquired && acquired.active !== undefined) {
		const active = acquired.active;
		const finished = active.runDir === undefined ? undefined : await readChildResult(active.runDir);
		if (finished !== undefined) {
			await finalizeRun(args.store, active, finished, args.ctx);
		} else if (active.pid !== undefined && !isProcessAlive(active.pid)) {
			await finalizeOrphan(args.store, active, args.ctx);
		} else {
			await rm(runDir, { recursive: true, force: true }).catch(() => {});
			throw invalid(
				"args",
				`alchemy: a ${active.command} run (${active.id}) is already in progress for ${target.folder} (${args.stage})`,
				{ message: messages.message("alreadyRunning") },
			);
		}
		acquired = await args.store.acquireRun(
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
	}

	if (!acquired.acquired || acquired.id === undefined) {
		await rm(runDir, { recursive: true, force: true }).catch(() => {});
		throw invalid("args", `alchemy: another run is already in progress for ${target.folder} (${args.stage})`, {
			message: messages.message("alreadyRunning"),
		});
	}

	const runId = acquired.id;
	const cleanEnv = buildCleanEnv(args.keys.envKeys);

	let pid: number;
	try {
		const supervisorPath = join(runDir, "supervisor.mjs");
		await writeFile(supervisorPath, SUPERVISOR_SCRIPT, { encoding: "utf8", mode: 0o600 });
		const child = spawn(process.execPath, [supervisorPath], {
			detached: true,
			stdio: ["pipe", "ignore", "ignore"],
			env: {
				PATH: cleanEnv.PATH!,
				TMPDIR: cleanEnv.TMPDIR!,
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
		const needles = buildNeedles(args.keys.secretValues);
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

	return waitForDetachedRun(
		args.store,
		{
			connection: args.connection,
			id: runId,
			command: args.command,
			folder: target.folder,
			config: target.config,
			stack: stackHint,
			stage: args.stage,
			who: args.who,
			startedAt: Date.now() as EpochMs,
			pid,
			runDir,
			lockKey,
		},
		args.ctx,
	);
}

/**
 * Recovers any runs left in `running` state after a plugin reload or Pi restart:
 * - Already finished (`result.json` present) -> finalized immediately.
 * - Still running (PID alive) -> watched in background until completion.
 * - Process gone with no `result.json` -> marked failed and lock released.
 */
export async function recoverRunningRuns(
	store: Reference<typeof AlchemyStore>,
	ctx: Context,
	watchers: Set<Promise<unknown>>,
): Promise<void> {
	const running = await store.listRunning({}, ctx);
	for (const row of running) {
		const finished = row.runDir === undefined ? undefined : await readChildResult(row.runDir);
		if (finished !== undefined) {
			await finalizeRun(store, row, finished, ctx);
			continue;
		}
		if (row.pid !== undefined && isProcessAlive(row.pid)) {
			const watcher = waitForDetachedRun(store, row, ctx)
				.catch(() => {})
				.finally(() => watchers.delete(watcher));
			watchers.add(watcher);
		} else {
			await finalizeOrphan(store, row, ctx);
		}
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
	const tempHome = await mkdtemp(join(tmpdir(), "pi-alchemy-secret-home-"));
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
			const child = spawn(alchemyBin, cliArgs, {
				cwd: target.folder,
				env,
				stdio: ["ignore", "pipe", "pipe"],
			});
			let out = "";
			let err = "";
			child.stdout.setEncoding("utf8");
			child.stderr.setEncoding("utf8");
			child.stdout.on("data", (chunk: string) => {
				out += chunk;
			});
			child.stderr.on("data", (chunk: string) => {
				err += chunk;
			});
			child.on("error", (error) => resolvePromise({ exitCode: 1, stdout: out, stderr: error.message }));
			child.on("close", (code) => resolvePromise({ exitCode: code, stdout: out, stderr: err }));
		});

		if (exitCode !== 0) {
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
