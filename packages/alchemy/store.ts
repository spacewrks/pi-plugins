// The Alchemy server store (`AlchemyStore`): every run in history (including in-flight runs tracked by pid + runDir so
// they survive plugin reloads and Pi restarts) and every deployed stack+stage with its protection mark and public
// outputs. Never stores master keys, service keys, Infisical tokens, or unredacted secret outputs.

import {
	and,
	arr,
	bool,
	EpochMs,
	epochNow,
	eq,
	type FacetHost,
	int,
	invalid,
	json,
	method,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	type Static,
	str,
	union,
	uuidv7,
} from "@earendil-works/pi-roam/v1";
import {
	ConnectionId,
	PlannedChange,
	ResourceSummary,
	RunCommand,
	RunDetail,
	RunId,
	RunStatus,
	RunSummary,
	StackSummary,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { alchemyPlugin } from "./plugin.ts";

/** One run row, kept newest-last by UUIDv7 `id` so descending queries show newest runs first. */
const Runs = alchemyPlugin.table("runs", {
	version: 1,
	columns: {
		connection: ConnectionId,
		id: RunId,
		command: str(),
		folder: str(),
		config: str(),
		stack: str(),
		stage: str(),
		status: str(),
		who: str(),
		startedAt: EpochMs,
		finishedAt: opt(EpochMs),
		pid: opt(int()),
		runDir: opt(str()),
		lockKey: str(),
		summary: str(),
		changes: json(arr(PlannedChange), { version: 1 }),
		log: str(),
		error: str(),
	},
	key: ["connection", "id"],
});

/** One deployed stack+stage row. Removed on successful destroy. */
const Stacks = alchemyPlugin.table("stacks", {
	version: 1,
	columns: {
		connection: ConnectionId,
		stack: str(),
		stage: str(),
		folder: str(),
		config: str(),
		protected: bool(),
		outputs: str(),
		secretOutputs: json(arr(str()), { version: 1 }),
		resources: json(arr(ResourceSummary), { version: 1 }),
		lastRunId: str(),
		updatedAt: EpochMs,
	},
	key: ["connection", "stack", "stage"],
});

/** Consumed protected-stack approval request ids so an approval can never be replayed. */
const Approvals = alchemyPlugin.table("approvals", {
	version: 1,
	columns: {
		connection: ConnectionId,
		request: str(),
		operation: str(),
		stack: str(),
		stage: str(),
		consumedAt: EpochMs,
	},
	key: ["connection", "request"],
});

/** Active run record returned for recovery and lock checks. */
export const RunningRow = obj({
	connection: ConnectionId,
	id: RunId,
	command: RunCommand,
	folder: str(),
	config: str(),
	stack: str(),
	stage: str(),
	who: str(),
	startedAt: EpochMs,
	pid: opt(int()),
	runDir: opt(str()),
	lockKey: str(),
});
export type RunningRow = Static<typeof RunningRow>;

/** The Alchemy store contract, local to the server host. */
export const AlchemyStore = alchemyPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** Deployed stacks for a connection. */
		stacks: queries(StackSummary, {
			ofConnection: obj({ connection: ConnectionId }),
		}),
		/** Run history summaries (newest first) for a connection. */
		runs: queries(RunSummary, {
			ofConnection: obj({ connection: ConnectionId }),
		}),
		/** Reads one run with its full cleaned log. */
		readRun: method(obj({ connection: ConnectionId, id: RunId }), RunDetail),
		/** Lists every run currently marked `running` across all connections (for startup recovery). */
		listRunning: method(obj({}), arr(RunningRow)),
		/** Reads one run while it is still `running` (`null` once it finished), for a watcher refreshing its `pid`. */
		getRunning: method(obj({ connection: ConnectionId, id: RunId }), union([RunningRow, nul()])),
		/**
		 * Atomically checks that no run is `running` for `lockKey` and inserts a new `running` row.
		 * Answers `{ acquired: true, id, startedAt }` or `{ acquired: false, active }` (the run holding the lock).
		 */
		acquireRun: method(
			obj({
				connection: ConnectionId,
				command: RunCommand,
				folder: str(),
				config: str(),
				stack: str(),
				stage: str(),
				who: str(),
				lockKey: str(),
				runDir: str(),
			}),
			obj({
				acquired: bool(),
				id: opt(RunId),
				startedAt: opt(EpochMs),
				active: opt(RunningRow),
			}),
		),
		/** Records the detached supervisor PID once spawned. */
		attachPid: method(obj({ connection: ConnectionId, id: RunId, pid: int() })),
		/**
		 * Marks a run finished (`succeeded` or `failed`) and clears its `pid` and `runDir`; answers whether this call made
		 * that change. A run already finished (a second watcher, a recovery racing the first one) is left as it is: the
		 * first answer stands.
		 */
		finishRun: method(
			obj({
				connection: ConnectionId,
				id: RunId,
				status: RunStatus,
				stack: str(),
				summary: str(),
				changes: arr(PlannedChange),
				log: str(),
				error: str(),
				finishedAt: opt(EpochMs),
			}),
			bool(),
		),
		/** Looks up a deployed stack by exact `(stack, stage)`. */
		getStack: method(obj({ connection: ConnectionId, stack: str(), stage: str() }), union([StackSummary, nul()])),
		/** Looks up a deployed stack by `(folder, config, stage)`, or by `(stack, stage)` if `stack` is non-empty. */
		findStack: method(
			obj({ connection: ConnectionId, folder: str(), config: str(), stack: str(), stage: str() }),
			union([StackSummary, nul()]),
		),
		/** Upserts a deployed stack after a successful deploy, preserving its `protected` mark if already set. */
		upsertStack: method(
			obj({
				connection: ConnectionId,
				stack: str(),
				stage: str(),
				folder: str(),
				config: str(),
				outputs: str(),
				secretOutputs: arr(str()),
				resources: arr(ResourceSummary),
				lastRunId: str(),
			}),
		),
		/** Removes a stack row after a successful destroy. */
		deleteStack: method(obj({ connection: ConnectionId, stack: str(), stage: str() })),
		/** Whether any deployed stack on `stage` is marked protected (for fail-closed dynamic-name checks). */
		hasProtectedOnStage: method(obj({ connection: ConnectionId, stage: str() }), bool()),
		/** Atomically consumes an approval request id; answers `false` if it was already used. */
		consumeApproval: method(
			obj({ connection: ConnectionId, request: str(), operation: str(), stack: str(), stage: str() }),
			bool(),
		),
		/** Sets or clears a stack's `protected` mark; answers the committed value. */
		setProtected: method(obj({ connection: ConnectionId, stack: str(), stage: str(), protected: bool() }), bool()),
	},
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(AlchemyStore, (_params, self) => {
		const runs = self.table(Runs);
		const stacks = self.table(Stacks);
		const approvals = self.table(Approvals);

		return {
			stacks: self.queries(
				stacks,
				{
					map: (row): StackSummary => ({
						stack: row.stack,
						stage: row.stage,
						folder: row.folder,
						config: row.config,
						protected: row.protected,
						outputs: row.outputs,
						secretOutputs: row.secretOutputs,
						resources: row.resources,
						lastRunId: row.lastRunId,
						updatedAt: row.updatedAt,
					}),
					reads: [
						"stack",
						"stage",
						"folder",
						"config",
						"protected",
						"outputs",
						"secretOutputs",
						"resources",
						"lastRunId",
						"updatedAt",
					],
				},
				{
					ofConnection: ({ connection }) =>
						query(Stacks)
							.where((row) => eq(row.connection, connection))
							.orderBy((row) => row.stack, "asc")
							.orderBy((row) => row.stage, "asc"),
				},
			),
			runs: self.queries(
				runs,
				{
					map: (row): RunSummary => ({
						id: row.id,
						command: row.command as RunCommand,
						folder: row.folder,
						config: row.config,
						stack: row.stack,
						stage: row.stage,
						status: row.status as RunStatus,
						who: row.who,
						startedAt: row.startedAt,
						...(row.finishedAt === undefined ? {} : { finishedAt: row.finishedAt }),
						summary: row.summary,
						changes: row.changes,
						error: row.error,
					}),
					reads: [
						"id",
						"command",
						"folder",
						"config",
						"stack",
						"stage",
						"status",
						"who",
						"startedAt",
						"finishedAt",
						"summary",
						"changes",
						"error",
					],
				},
				{
					ofConnection: ({ connection }) =>
						query(Runs)
							.where((row) => eq(row.connection, connection))
							.orderBy((row) => row.id, "desc"),
				},
			),
			readRun: ({ connection, id }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(runs, { connection, id });
					if (row === undefined) throw invalid("args", `alchemy: run ${id} not found`);
					return {
						id: row.id,
						command: row.command as RunCommand,
						folder: row.folder,
						config: row.config,
						stack: row.stack,
						stage: row.stage,
						status: row.status as RunStatus,
						who: row.who,
						startedAt: row.startedAt,
						...(row.finishedAt === undefined ? {} : { finishedAt: row.finishedAt }),
						summary: row.summary,
						changes: row.changes,
						error: row.error,
						log: row.log,
					};
				}, ctx),
			listRunning: (_args, ctx) =>
				self.tx(async (tx) => {
					const out: RunningRow[] = [];
					for await (const row of tx.rows(
						runs,
						query(Runs).where((r) => eq(r.status, "running")),
					)) {
						out.push(toRunningRow(row));
					}
					return out;
				}, ctx),
			getRunning: ({ connection, id }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(runs, { connection, id });
					return row === undefined || row.status !== "running" ? null : toRunningRow(row);
				}, ctx),
			acquireRun: ({ connection, command, folder, config, stack, stage, who, lockKey, runDir }, ctx) =>
				self.tx(async (tx) => {
					let conflict: RunningRow | undefined;
					for await (const r of tx.rows(
						runs,
						query(Runs).where((r) => and(eq(r.connection, connection), eq(r.status, "running"))),
					)) {
						if (r.lockKey === lockKey || (stack !== "" && r.stack === stack && r.stage === stage)) {
							conflict = toRunningRow(r);
							break;
						}
					}
					if (conflict !== undefined) {
						return { acquired: false, active: conflict };
					}
					const id = uuidv7() as RunId;
					const startedAt = epochNow();
					tx.put(runs, {
						connection,
						id,
						command,
						folder,
						config,
						stack,
						stage,
						status: "running",
						who,
						startedAt,
						runDir,
						lockKey,
						summary: "",
						changes: [],
						log: "",
						error: "",
					});
					return { acquired: true, id, startedAt };
				}, ctx),
			attachPid: ({ connection, id, pid }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(runs, { connection, id });
					if (row === undefined || row.status !== "running") return null;
					tx.put(runs, { ...row, pid });
					return null;
				}, ctx),
			finishRun: ({ connection, id, status, stack, summary, changes, log, error, finishedAt }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(runs, { connection, id });
					if (row === undefined || row.status !== "running") return false;
					const next: typeof row = {
						connection: row.connection,
						id: row.id,
						command: row.command,
						folder: row.folder,
						config: row.config,
						stack: stack || row.stack,
						stage: row.stage,
						status,
						who: row.who,
						startedAt: row.startedAt,
						finishedAt: finishedAt ?? epochNow(),
						lockKey: row.lockKey,
						summary,
						changes,
						log,
						error,
					};
					tx.put(runs, next);
					return true;
				}, ctx),
			getStack: ({ connection, stack, stage }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(stacks, { connection, stack, stage });
					return row === undefined ? null : toStackSummary(row);
				}, ctx),
			findStack: ({ connection, folder, config, stack, stage }, ctx) =>
				self.tx(async (tx) => {
					let byTarget: ReturnType<typeof toStackSummary> | null = null;
					for await (const r of tx.rows(
						stacks,
						query(Stacks).where((r) => eq(r.connection, connection)),
					)) {
						if (r.folder === folder && r.config === config && r.stage === stage) {
							byTarget = toStackSummary(r);
							break;
						}
					}
					const named =
						stack !== ""
							? await tx
									.get(stacks, { connection, stack, stage })
									.then((r) => (r === undefined ? null : toStackSummary(r)))
							: null;
					// Never let a decoy stack name hide a protected stack at this target (or vice versa).
					if (byTarget?.protected === true) return byTarget;
					if (named?.protected === true) return named;
					return byTarget ?? named;
				}, ctx),
			hasProtectedOnStage: ({ connection, stage }, ctx) =>
				self.tx(async (tx) => {
					for await (const r of tx.rows(
						stacks,
						query(Stacks).where((r) => eq(r.connection, connection)),
					)) {
						if (r.stage === stage && r.protected) return true;
					}
					return false;
				}, ctx),
			consumeApproval: ({ connection, request, operation, stack, stage }, ctx) =>
				self.tx(async (tx) => {
					const existing = await tx.get(approvals, { connection, request });
					if (existing !== undefined) return false;
					tx.put(approvals, {
						connection,
						request,
						operation,
						stack,
						stage,
						consumedAt: epochNow(),
					});
					return true;
				}, ctx),
			upsertStack: (
				{ connection, stack, stage, folder, config, outputs, secretOutputs, resources, lastRunId },
				ctx,
			) =>
				self.tx(async (tx) => {
					const prev = await tx.get(stacks, { connection, stack, stage });
					tx.put(stacks, {
						connection,
						stack,
						stage,
						folder,
						config,
						protected: prev?.protected ?? false,
						outputs,
						secretOutputs,
						resources,
						lastRunId,
						updatedAt: epochNow(),
					});
					return null;
				}, ctx),
			deleteStack: ({ connection, stack, stage }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(stacks, { connection, stack, stage });
					return null;
				}, ctx),
			setProtected: ({ connection, stack, stage, protected: value }, ctx) =>
				self.tx(async (tx) => {
					const row = await tx.get(stacks, { connection, stack, stage });
					if (row === undefined) {
						throw invalid("args", `alchemy: stack ${stack} (${stage}) is not deployed`, {
							message: messages.message("noStacks"),
						});
					}
					tx.put(stacks, { ...row, protected: value, updatedAt: epochNow() });
					return value;
				}, ctx),
		};
	});
}

function toRunningRow(row: {
	connection: ConnectionId;
	id: RunId;
	command: string;
	folder: string;
	config: string;
	stack: string;
	stage: string;
	who: string;
	startedAt: EpochMs;
	pid?: number;
	runDir?: string;
	lockKey: string;
}): RunningRow {
	return {
		connection: row.connection,
		id: row.id,
		command: row.command as RunCommand,
		folder: row.folder,
		config: row.config,
		stack: row.stack,
		stage: row.stage,
		who: row.who,
		startedAt: row.startedAt,
		...(row.pid === undefined ? {} : { pid: row.pid }),
		...(row.runDir === undefined ? {} : { runDir: row.runDir }),
		lockKey: row.lockKey,
	};
}

function toStackSummary(row: {
	stack: string;
	stage: string;
	folder: string;
	config: string;
	protected: boolean;
	outputs: string;
	secretOutputs: string[];
	resources: ResourceSummary[];
	lastRunId: string;
	updatedAt: EpochMs;
}): StackSummary {
	return {
		stack: row.stack,
		stage: row.stage,
		folder: row.folder,
		config: row.config,
		protected: row.protected,
		outputs: row.outputs,
		secretOutputs: row.secretOutputs,
		resources: row.resources,
		lastRunId: row.lastRunId,
		updatedAt: row.updatedAt,
	};
}
