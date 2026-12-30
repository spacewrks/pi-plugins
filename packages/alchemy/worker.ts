// The Alchemy agent tools (`services`, `plan`, `deploy`, `destroy`, `stacks`) and the protected-stack approval gate.
// Each tool resolves Pi's Alchemy connection in effect for the session automatically via `inEffectAt`, so agents never
// look up a connection id or handle any master/service key value.

import {
	arr,
	bool,
	type Context,
	defineFacet,
	described,
	forbidden,
	invalid,
	type JsonValue,
	obj,
	oneOf,
	opt,
	type Reference,
	type RequestId,
	type SessionId,
	SessionRequestWrites,
	str,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import {
	chord,
	hook,
	RequestSettled,
	type RequestSettledValue,
	raiseAsAgents,
	ToolTask,
	withRequestInvocation,
} from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, inEffectAt, thingTools } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	AlchemyApproval,
	ConfigPath,
	ConnectionKind,
	DEPLOY_TOOL,
	DESTROY_TOOL,
	FolderPath,
	PlannedChange,
	ResourceSummary,
	RunId,
	StageName,
} from "./contract.ts";
import { alchemyPlugin } from "./plugin.ts";

/** Memo key holding the approval request raised for a gated tool call. */
const ASKED = alchemyPlugin.id("approval-asked");

type Asked = {
	readonly request: RequestId;
	readonly key: string;
};

/** How a `folder` argument is read, as every tool that runs alchemy says it. */
const FOLDER_NOTE = "Absolute path of the project folder (package.json, alchemy.run.ts).";

/** How a `stage` argument is read. */
const STAGE_NOTE = "Stage name: lowercase letters, digits, '-' or '_'.";

/** How a `config` argument is read. */
const CONFIG_NOTE = "Entrypoint inside folder (default 'alchemy.run.ts').";

const NAMESPACE_DESCRIPTION =
	"Alchemy: provision and destroy cloud infrastructure (Cloudflare, Boat, etc.) without touching a key value.";

/**
 * `api()`'s header shows instructions of at most 400 characters inline; longer ones are only a pointer to
 * `describeNamespace()`. These stay under that, and the whole starter project lives in `services`' description.
 */
const NAMESPACE_INSTRUCTIONS = [
	"Copy the starter project in the services() description (packages, worker.ts, alchemy.run.ts) into a folder: plan() previews, deploy() applies, stacks() lists, destroy() removes.",
	'Every run gets the keys as environment variables: master keys from the Infisical root, app keys from /services (Config.Redacted("NAME")).',
].join(" ");

export default defineFacet((_host, self) => {
	let activeSession: SessionId | undefined;
	thingTools(self, ConnectionKind, {
		description: NAMESPACE_DESCRIPTION,
		instructions: NAMESPACE_INSTRUCTIONS,
		tools: ({ here }) => {
			activeSession = here.info.value.workspace as SessionId;
			return [services(here), plan(here), deploy(here), destroy(here), stacks(here)];
		},
		hooks: [protectedGate(() => activeSession)],
	});
});

/** Resolves the Alchemy connection thing in effect at `here`, requiring `tick` and refusing cleanly otherwise. */
async function resolveConnectionWith<T extends "read" | "run">(
	here: Reference<typeof Workspace>,
	tick: T,
	ctx: Parameters<typeof inEffectAt>[3],
) {
	const ref = await inEffectAt(here, undefined, ConnectionKind, ctx);
	if (ref === undefined) {
		throw invalid("args", "alchemy: no Alchemy connection is in effect in this session");
	}
	const narrowed = withTicks(ref, tick);
	if (narrowed === undefined) {
		throw forbidden(`alchemy: this session's agents do not have '${tick}' permission on Alchemy`);
	}
	return narrowed;
}

/**
 * `services`' description: the whole starter project a fresh agent needs, and the names of the keys it gets. The
 * starter lives here once, so that `api("<namespace>")` shows it whole: code mode cuts a namespace whose tools and
 * instructions together pass 6000 characters, while a tool asked for by name is never cut. Keep these texts lean.
 */
const SERVICES_DESCRIPTION = [
	"Lists the Alchemy connection's status and the NAMES (never values) of the master keys, the app keys under /services, and the starter project:",
	"",
	"package.json: alchemy@2.0.0-beta.88, @alchemy.run/cloudflare@2.0.0-beta.88, @alchemy.run/boat@2.0.0-beta.88, effect@4.2.0, @effect/platform-node@4.2.0; `~/.bun/bin/bun install` (or `npm install`) — a run uses the folder's own node_modules/.bin/alchemy.",
	"",
	"worker.ts — one Worker per file, importing only @alchemy.run/cloudflare and effect/*, never `alchemy` or Cloudflare.providers()/Cloudflare.state():",
	"```ts",
	'import * as Cloudflare from "@alchemy.run/cloudflare";',
	'import * as Effect from "effect/Effect";',
	'import * as HttpServerResponse from "effect/http/HttpServerResponse";',
	"",
	'export default Cloudflare.Worker("Api", { main: import.meta.url, url: true }, Effect.gen(function* () {',
	'  return { fetch: Effect.gen(function* () { return HttpServerResponse.text("Hello, world!"); }) };',
	"}));",
	"```",
	"",
	'alchemy.run.ts — always reuse Pi\'s shared state store (`Cloudflare.state({ workerName: "pi-alchemy-state" })`):',
	"```ts",
	'import * as Alchemy from "alchemy";',
	'import * as Boat from "@alchemy.run/boat";',
	'import * as Cloudflare from "@alchemy.run/cloudflare";',
	'import * as Effect from "effect/Effect";',
	'import * as Layer from "effect/Layer";',
	'import Api from "./worker.ts";',
	"",
	'export default Alchemy.Stack("MyApp", {',
	"  providers: Layer.mergeAll(Cloudflare.providers(), Boat.providers()),",
	'  state: Cloudflare.state({ workerName: "pi-alchemy-state" }),',
	"}, Effect.gen(function* () {",
	"  const worker = yield* Api;",
	'  const boat = yield* Boat.ApiKey("SandboxKey", { actions: ["sandbox.create", "sandbox.read", "sandbox.delete-own", "exec"] });',
	"  return { url: worker.url, boatKey: boat.key };",
	"}));",
	"```",
	"",
	'An app service key: `yield* Config.Redacted("NAME")` in Construction (effect/Config), `Redacted.value(key)` at run time. Boat\'s `full-sandbox` preset cannot create, resume or delete sandboxes: pass explicit `actions`. Stages: ^[a-z0-9][a-z0-9_-]*$.',
].join("\n");

/** `spacewrks__alchemy__connection__services`: key names (master keys and app service keys), never values. */
function services(here: Reference<typeof Workspace>) {
	return defineTool({
		name: "services",
		description: SERVICES_DESCRIPTION,
		parameters: obj({}),
		structuredOutputSchema: obj({
			status: described(oneOf("unconnected", "connected", "failed"), "Whether Alchemy reached Infisical."),
			masterKeys: described(arr(str()), "Names of the provisioning keys each run gets as environment variables."),
			serviceKeys: described(arr(str()), "Names of the app keys a stack reads with Config.Redacted."),
		}),
		replay: "safe",
		execute: async (_args, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const read = await resolveConnectionWith(here, "read", ctx);
					return {
						status: read.status.value,
						masterKeys: read.keys.value,
						serviceKeys: read.serviceKeys.value,
					};
				}, context),
			),
	});
}

/** `spacewrks__alchemy__connection__plan`: previews changes without applying. */
function plan(here: Reference<typeof Workspace>) {
	return defineTool({
		name: "plan",
		description:
			"Previews what a deploy would create, update, replace, orphan or delete without touching any cloud resource: runs the folder's own alchemy with the keys injected.",
		parameters: obj({
			folder: described(FolderPath, FOLDER_NOTE),
			stage: described(StageName, STAGE_NOTE),
			config: opt(described(ConfigPath, CONFIG_NOTE)),
		}),
		structuredOutputSchema: obj({
			runId: RunId,
			stack: str(),
			stage: str(),
			status: oneOf("succeeded", "failed"),
			summary: str(),
			changes: described(arr(PlannedChange), "The resources a deploy would create, update, replace or delete."),
			log: str(),
			error: str(),
		}),
		replay: "safe",
		execute: async ({ folder, stage, config }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const deployer = await resolveConnectionWith(here, "run", ctx);
					const res = await deployer.plan({ folder, stage, ...(config === undefined ? {} : { config }) }, ctx);
					return {
						runId: res.runId,
						stack: res.stack,
						stage: res.stage,
						status: res.status,
						summary: res.summary,
						changes: res.changes,
						log: res.log,
						error: res.error,
					};
				}, context),
			),
	});
}

/** `spacewrks__alchemy__connection__deploy`: deploys a stack for a stage. */
function deploy(here: Reference<typeof Workspace>) {
	return defineTool({
		name: "deploy",
		description:
			"Deploys the stack for a stage: runs the folder's own alchemy with the keys injected, and answers the status, changes, public outputs (secrets masked) and log. An ordinary stack deploys at once; a protected stack's deletes, replacements or orphaned resources wait for a person's approval.",
		parameters: obj({
			folder: described(FolderPath, FOLDER_NOTE),
			stage: described(StageName, STAGE_NOTE),
			config: opt(described(ConfigPath, CONFIG_NOTE)),
		}),
		structuredOutputSchema: obj({
			runId: RunId,
			stack: str(),
			stage: str(),
			status: oneOf("succeeded", "failed"),
			summary: str(),
			changes: arr(PlannedChange),
			outputs: described(str(), "Public outputs as JSON; each secret is the string '<redacted>'."),
			secretOutputs: described(arr(str()), "Output paths whose values are secret."),
			log: str(),
			error: str(),
		}),
		execute: async ({ folder, stage, config }, api, context) => {
			const asked = await api.memo<Asked>(ASKED, context);
			return answered(
				await chord(async (ctx) => {
					const deployer = await resolveConnectionWith(here, "run", ctx);
					const res = await deployer.deploy(
						{
							folder,
							stage,
							...(config === undefined ? {} : { config }),
							...(asked === undefined ? {} : { approval: asked.request }),
						},
						ctx,
					);
					return {
						runId: res.runId,
						stack: res.stack,
						stage: res.stage,
						status: res.status,
						summary: res.summary,
						changes: res.changes,
						outputs: res.outputs,
						secretOutputs: res.secretOutputs,
						log: res.log,
						error: res.error,
					};
				}, context),
			);
		},
	});
}

/** `spacewrks__alchemy__connection__destroy`: destroys all resources in a stack+stage. */
function destroy(here: Reference<typeof Workspace>) {
	return defineTool({
		name: "destroy",
		description:
			"Destroys every resource of a stack and stage (a Boat API key included). An ordinary stack goes without asking; a protected one waits for a person's approval.",
		parameters: obj({
			folder: described(FolderPath, FOLDER_NOTE),
			stage: described(StageName, STAGE_NOTE),
			config: opt(described(ConfigPath, CONFIG_NOTE)),
		}),
		structuredOutputSchema: obj({
			runId: RunId,
			stack: str(),
			stage: str(),
			status: oneOf("succeeded", "failed"),
			summary: str(),
			changes: arr(PlannedChange),
			log: str(),
			error: str(),
		}),
		execute: async ({ folder, stage, config }, api, context) => {
			const asked = await api.memo<Asked>(ASKED, context);
			return answered(
				await chord(async (ctx) => {
					const deployer = await resolveConnectionWith(here, "run", ctx);
					const res = await deployer.destroy(
						{
							folder,
							stage,
							...(config === undefined ? {} : { config }),
							...(asked === undefined ? {} : { approval: asked.request }),
						},
						ctx,
					);
					return {
						runId: res.runId,
						stack: res.stack,
						stage: res.stage,
						status: res.status,
						summary: res.summary,
						changes: res.changes,
						log: res.log,
						error: res.error,
					};
				}, context),
			);
		},
	});
}

/** `spacewrks__alchemy__connection__stacks`: lists deployed stacks, their resources and masked outputs. */
function stacks(here: Reference<typeof Workspace>) {
	return defineTool({
		name: "stacks",
		description:
			"Lists the deployed stacks and stages: folder, protection, resources, public outputs (secrets masked as '<redacted>') and which paths are secret.",
		parameters: obj({}),
		structuredOutputSchema: obj({
			stacks: arr(
				obj({
					stack: str(),
					stage: str(),
					folder: str(),
					config: str(),
					protected: described(bool(), "Whether its deletes and replacements need a person's approval."),
					outputs: described(str(), "Its public outputs as JSON, each secret the string '<redacted>'."),
					secretOutputs: arr(str()),
					resources: arr(ResourceSummary),
				}),
			),
		}),
		replay: "safe",
		execute: async (_args, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const read = await resolveConnectionWith(here, "read", ctx);
					return {
						stacks: read.stacks.value.map((s) => ({
							stack: s.stack,
							stage: s.stage,
							folder: s.folder,
							config: s.config,
							protected: s.protected,
							outputs: s.outputs,
							secretOutputs: s.secretOutputs,
							resources: s.resources,
						})),
					};
				}, context),
			),
	});
}

/**
 * Gate on `deploy` and `destroy`: checks whether the target stack is protected and, for `deploy`, whether the plan
 * deletes or replaces any resource. If so, raises `AlchemyApproval` and parks the tool call until a person answers.
 */
function protectedGate(getSession: () => SessionId | undefined) {
	return hook(ToolTask, {
		beforeTool: async (call, api, context) => {
			if (call.name !== DEPLOY_TOOL && call.name !== DESTROY_TOOL) return undefined;
			const operation = call.name === DESTROY_TOOL ? ("destroy" as const) : ("deploy" as const);
			const folder = typeof call.arguments.folder === "string" ? call.arguments.folder : "";
			const stage = typeof call.arguments.stage === "string" ? call.arguments.stage : "";
			const config = typeof call.arguments.config === "string" ? call.arguments.config : undefined;
			if (folder === "" || stage === "") return undefined;

			const asked = await api.memo<Asked>(ASKED, context);

			// Ask the server if the stack is protected and what destructive changes (if any) are planned.
			let resolvedSession: SessionId | undefined = getSession();
			const check = await chord(async (ctx) => {
				const session = resolvedSession ?? (ctx.principal?.kind === "worker" ? ctx.principal.session : undefined);
				if (session === undefined) throw invalid("args", "alchemy: no session in context");
				resolvedSession = session;
				const here = await ctx.get(Workspace, { workspace: session });
				try {
					const deployer = await resolveConnectionWith(here, "run", ctx);
					return await deployer.checkProtection(
						{ folder, stage, ...(config === undefined ? {} : { config }), operation },
						ctx,
					);
				} finally {
					here.release();
				}
			}, context);

			const needsApproval = check.protected && (operation === "destroy" || check.destructive.length > 0);
			if (!needsApproval) {
				if (asked !== undefined && resolvedSession !== undefined) {
					await withdraw(resolvedSession, asked.request, context);
				}
				return undefined;
			}

			const changeSig = check.destructive
				.map((c) => `${c.action}:${c.fqn}:${c.resourceType}`)
				.sort()
				.join("|");
			const key = `${operation}:${check.stack}:${stage}:${changeSig}`;

			if (asked !== undefined && asked.key !== key) {
				return {
					block:
						`alchemy: the changes planned for protected stack ${check.stack} (${stage}) are not the ones a person was asked about, ` +
						"so nothing was changed. Run deploy again to ask about the new changes.",
				};
			}

			const settled = asked === undefined ? undefined : await api.readSignal(RequestSettled, asked.request, context);
			if (settled?.kind === "value") {
				return approved(settled.value) ? undefined : { block: refusal(settled.value.status) };
			}

			const gated = { conversationId: api.conversationId, callId: call.id, taskId: api.taskId };
			const why =
				operation === "destroy"
					? `The agent wants to destroy protected stack ${check.stack} (${stage}).`
					: `The agent wants to delete or replace resources in protected stack ${check.stack} (${stage}).`;

			let receipt: Awaited<ReturnType<typeof raiseAsAgents>>;
			try {
				receipt = await raiseAsAgents(
					AlchemyApproval,
					{
						input: {
							operation,
							stack: check.stack,
							stage,
							folder,
							changes: check.destructive,
						},
						why,
					},
					withRequestInvocation(gated, context),
				);
			} catch (error) {
				if (asked === undefined) throw error;
				return { sleep: { signals: [RequestSettled.key(asked.request)] } };
			}

			if (asked === undefined) await api.memo<Asked>(ASKED, { request: receipt.request, key }, context);
			if (receipt.status !== "open" && receipt.status !== "resolved") {
				return { block: refusal(receipt.status) };
			}
			return { sleep: { signals: [RequestSettled.key(receipt.request)] } };
		},
	});
}

function approved({ status, result }: RequestSettledValue): boolean {
	return status === "resolved" && isAllow(result);
}

function isAllow(result: JsonValue | undefined): boolean {
	return typeof result === "object" && result !== null && !Array.isArray(result) && result.allow === true;
}

function refusal(status: string): string {
	return `alchemy: not approved (${status}), so nothing was changed. Ask the person to approve it, or to take the stack's protection away, and try again.`;
}

async function withdraw(session: SessionId, request: RequestId, context: Context): Promise<void> {
	try {
		await chord(async (ctx) => {
			const writes = await ctx.get(SessionRequestWrites, { session });
			try {
				await writes.withdraw({ request }, ctx);
			} finally {
				writes.release();
			}
		}, context);
	} catch {
		// Best-effort withdrawal if the request already closed.
	}
}
