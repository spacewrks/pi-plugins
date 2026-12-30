// The connection (`spacewrks.alchemy.connection`), approval request (`spacewrks.alchemy.approval`), and server-only
// secret reader (`spacewrks.alchemy.stack-secrets`). Data only: every facet imports it. No remote member ever answers
// a master key, a service key, an Infisical token, or a secret stack output.
import {
	admin,
	agentTool,
	arr,
	type Brand,
	bool,
	EpochMs,
	editor,
	type IdOf,
	method,
	nul,
	obj,
	oneOf,
	opt,
	participant,
	type RequestId,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { alchemyPlugin } from "./plugin.ts";

/** Where the connection stands: no sign-in saved yet, its last check worked, or it failed (`problem` says why). */
export const Status = oneOf("unconnected", "connected", "failed");

/** The project's slug the form starts with. */
export const DEFAULT_PROJECT = "alchemy-master-keys";

/** A master or service key's name: the environment variable Alchemy's providers or Config read. */
export const KeyName = str({ min: 1, max: 100, pattern: "^[A-Z][A-Z0-9_]*$" });

/** A stack's name, as declared in `Alchemy.Stack(name, ...)`. */
export const StackName = str({ min: 1, max: 200 });

/** A stage name, matching Alchemy's own stage rule. */
export const StageName = str({ min: 1, max: 100, pattern: "^[a-z0-9][a-z0-9_-]*$" });

/** An absolute folder path on the Pi machine where an Alchemy project lives. */
export const FolderPath = str({ min: 1, max: 4096, pattern: "^/" });

/** A relative entrypoint path inside a project folder (default `alchemy.run.ts`). */
export const ConfigPath = str({ min: 1, max: 500 });

/** A run's unique identifier (UUIDv7, sorting newest last by id). */
export type RunId = Brand<string, "spacewrks.alchemy.run">;
export const RunId = str<RunId>();

/** Which Alchemy operation a run performed. */
export const RunCommand = oneOf("plan", "deploy", "destroy");
export type RunCommand = Static<typeof RunCommand>;

/** Lifecycle state of a run. */
export const RunStatus = oneOf("running", "succeeded", "failed");
export type RunStatus = Static<typeof RunStatus>;

/** What Alchemy planned for a resource. */
export const ChangeAction = oneOf("create", "update", "adopted", "replace", "delete", "orphaned", "noop");
export type ChangeAction = Static<typeof ChangeAction>;

/** One resource's planned change. */
export const PlannedChange = obj({
	fqn: str(),
	logicalId: str(),
	resourceType: str(),
	action: ChangeAction,
});
export type PlannedChange = Static<typeof PlannedChange>;

/** One deployed resource in a stack. */
export const ResourceSummary = obj({
	fqn: str(),
	logicalId: str(),
	resourceType: str(),
});
export type ResourceSummary = Static<typeof ResourceSummary>;

/** One deployed stack+stage as shown to people and agents (secret outputs masked as `"<redacted>"`). */
export const StackSummary = obj({
	stack: str(),
	stage: str(),
	folder: str(),
	config: str(),
	protected: bool(),
	/** JSON-encoded public outputs with every secret replaced by `"<redacted>"`. */
	outputs: str(),
	/** Output keys/paths whose values are secrets. */
	secretOutputs: arr(str()),
	resources: arr(ResourceSummary),
	lastRunId: str(),
	updatedAt: EpochMs,
});
export type StackSummary = Static<typeof StackSummary>;

/** One run in history, without the full cleaned log body. */
export const RunSummary = obj({
	id: RunId,
	command: RunCommand,
	folder: str(),
	config: str(),
	stack: str(),
	stage: str(),
	status: RunStatus,
	who: str(),
	startedAt: EpochMs,
	finishedAt: opt(EpochMs),
	summary: str(),
	changes: arr(PlannedChange),
	error: str(),
});
export type RunSummary = Static<typeof RunSummary>;

/** One run with its full cleaned log. */
export const RunDetail = obj({
	id: RunId,
	command: RunCommand,
	folder: str(),
	config: str(),
	stack: str(),
	stage: str(),
	status: RunStatus,
	who: str(),
	startedAt: EpochMs,
	finishedAt: opt(EpochMs),
	summary: str(),
	changes: arr(PlannedChange),
	error: str(),
	log: str(),
});
export type RunDetail = Static<typeof RunDetail>;

/** Arguments for running `plan`, `deploy`, or `destroy`. */
export const RunRequest = obj({
	folder: FolderPath,
	stage: StageName,
	config: opt(ConfigPath),
	/** A settled approval request id, when approving a destructive change to a protected stack. */
	approval: opt(str<RequestId>()),
});
export type RunRequest = Static<typeof RunRequest>;

/** The outcome of a completed `plan`, `deploy`, or `destroy`. */
export const RunResult = obj({
	runId: RunId,
	command: RunCommand,
	stack: str(),
	stage: str(),
	status: oneOf("succeeded", "failed"),
	summary: str(),
	changes: arr(PlannedChange),
	/** JSON-encoded public outputs with every secret replaced by `"<redacted>"`. */
	outputs: str(),
	secretOutputs: arr(str()),
	/** Cleaned, redacted output log. */
	log: str(),
	error: str(),
});
export type RunResult = Static<typeof RunResult>;

/** Answer to `checkProtection`: whether a stack is protected and which destructive changes need approval. */
export const ProtectionCheck = obj({
	protected: bool(),
	stack: str(),
	stage: str(),
	resources: arr(ResourceSummary),
	destructive: arr(PlannedChange),
});
export type ProtectionCheck = Static<typeof ProtectionCheck>;

/** Version 1 of the connection kind, as shipped in 0.1.0. */
const ConnectionKindV1 = alchemyPlugin.thing("connection", {
	version: 1,
	state: {
		status: Status,
		/** The Infisical project's slug; `""` while unconnected. */
		project: str(),
		/** The names of the master keys there at the last check, sorted. */
		keys: arr(str()),
		/** What the last check failed with; `""` when it worked. */
		problem: str(),
	},
	methods: {
		/** Signs in with a machine identity and keeps the sign-in, once it could read the project. */
		connect: method(
			obj({
				project: str({ min: 1, max: 200, pattern: "^[a-z0-9][a-z0-9-]*$" }),
				clientId: str({ min: 1, max: 200 }),
				clientSecret: str({ min: 1, max: 1_000 }),
			}),
		),
		/** Reads the project again; answers whether that worked. */
		check: method(obj({}), bool()),
		/** Adds or replaces one master key in the project. */
		setKey: method(obj({ name: KeyName, value: str({ min: 1, max: 20_000 }) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["status", "project", "keys", "problem"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "connect", "check", "setKey"],
			atLeast: admin,
		},
	},
	seed: { name: "Alchemy", input: {} },
});

/** The connection to the Infisical project holding the master keys, plus service keys, stacks, runs and runner methods. */
export const ConnectionKind = ConnectionKindV1.evolve(
	(e) =>
		e
			.addState("serviceKeys", arr(str()))
			.addState("stacks", arr(StackSummary))
			.addState("runs", arr(RunSummary))
			.addMethod("setServiceKey", obj({ name: KeyName, value: str({ min: 1, max: 20_000 }) }), nul())
			.addMethod("setProtected", obj({ stack: StackName, stage: StageName, protected: bool() }), bool())
			.addMethod("readRun", obj({ id: RunId }), RunDetail)
			.addMethod(
				"checkProtection",
				obj({
					folder: FolderPath,
					stage: StageName,
					config: opt(ConfigPath),
					operation: oneOf("deploy", "destroy"),
				}),
				ProtectionCheck,
			)
			.addMethod("plan", RunRequest, RunResult)
			.addMethod("deploy", RunRequest, RunResult)
			.addMethod("destroy", RunRequest, RunResult)
			.changeTick("read", {
				label: messages.message("tickRead"),
				gives: ["status", "project", "keys", "serviceKeys", "problem", "stacks", "runs", "readRun"],
			})
			.addTick("run", {
				label: messages.message("tickDeploy"),
				gives: ["read", "checkProtection", "plan", "deploy", "destroy"],
			})
			.addTick("protect", {
				label: messages.message("tickProtect"),
				gives: ["read", "setProtected"],
			})
			.changeTick("edit", {
				label: messages.message("tickEdit"),
				gives: ["read", "protect", "connect", "check", "setKey", "setServiceKey"],
			}),
	{
		for: { protect: "people" },
		atLeast: {
			run: { people: editor, agents: viewer },
			protect: editor,
		},
	},
);

export type ConnectionId = IdOf<typeof ConnectionKind>;
export const ConnectionId = str<ConnectionId>();

/** Installed agent tool names, shared between the worker tools and the protected-stack gate. */
export const SERVICES_TOOL = agentTool(ConnectionKind.name, "services");
export const PLAN_TOOL = agentTool(ConnectionKind.name, "plan");
export const DEPLOY_TOOL = agentTool(ConnectionKind.name, "deploy");
export const DESTROY_TOOL = agentTool(ConnectionKind.name, "destroy");
export const STACKS_TOOL = agentTool(ConnectionKind.name, "stacks");

/** Approval request raised when an agent wants to destroy a protected stack or delete/replace one of its resources. */
export const AlchemyApproval = alchemyPlugin.request("approval", {
	version: 1,
	input: obj({
		operation: oneOf("deploy", "destroy"),
		stack: str(),
		stage: str(),
		folder: str(),
		changes: arr(PlannedChange),
	}),
	answer: obj({ allow: bool() }),
	answeredBy: { atLeast: participant },
	raisedBy: "agents",
	workerRaise: true,
	notice: false,
	title: messages.message("approvalTitle"),
	describe: ({ operation, stack, stage, changes }) => {
		if (operation === "destroy") return `Destroy protected stack ${stack} (${stage})`;
		const list = changes.map((c) => `${c.action} ${c.fqn} (${c.resourceType})`).join(", ");
		return `Modify protected stack ${stack} (${stage}): ${list || "destructive change"}`;
	},
	waiting: "Waiting for a person to approve changes to a protected stack",
});

/**
 * Server-only contract for other plugins to read one secret output of a deployed stack (e.g. a sandbox plugin reading
 * its Boat API key). Local contracts exist only inside the server host: neither browsers nor agents can call them.
 */
export const StackSecrets = alchemyPlugin.local("stack-secrets", {
	version: 1,
	params: {},
	members: {
		readSecretOutput: method(
			obj({
				stack: StackName,
				stage: StageName,
				/** Top-level output key or dot-separated path (e.g. `"boatKey"` or `"boat.key"`). */
				output: str({ min: 1, max: 200 }),
			}),
			obj({ value: str() }),
		),
	},
});
