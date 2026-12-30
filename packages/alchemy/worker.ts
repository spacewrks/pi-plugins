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

const NAMESPACE_DESCRIPTION =
	"Alchemy: provision, inspect and destroy cloud infrastructure (Cloudflare, Boat, etc.) without touching master keys.";

const NAMESPACE_INSTRUCTIONS = [
	"Provision infrastructure with Alchemy (alchemy@2.0.0-beta.88, effect@4.2.0) — the plugin supplies master keys and service keys as environment variables and scrubs all secrets from output.",
	'Workflow: 1) Call services() to see available master keys and service keys. 2) Create a project folder with package.json (alchemy@2.0.0-beta.88, @effect/platform-node@4.2.0, effect@4.2.0, plus providers like @alchemy.run/cloudflare@2.0.0-beta.88, @alchemy.run/boat@2.0.0-beta.88) and install deps (`/home/pete/.bun/bin/bun install` or `npm install`). 3) Put each Cloudflare Worker in its own file (e.g. `worker.ts`, importing only `@alchemy.run/cloudflare` and `effect/*`, NOT `alchemy` or `Cloudflare.providers()`/`Cloudflare.state()`, so the Worker bundle stays small and avoids Node-only imports). 4) Write `alchemy.run.ts` using `Cloudflare.state({ workerName: "pi-alchemy-state" })`. 5) Run plan(), then deploy(), and destroy() when done.',
	"Starter `worker.ts`:",
	"```ts",
	'import * as Cloudflare from "@alchemy.run/cloudflare";',
	'import * as Config from "effect/Config";',
	'import * as Effect from "effect/Effect";',
	'import * as HttpServerResponse from "effect/http/HttpServerResponse";',
	"",
	'export default Cloudflare.Worker("Api", { main: import.meta.url, url: true }, Effect.gen(function* () {',
	'  // Optional app service key from /services: const apiKey = yield* Config.Redacted("OPENAI_API_KEY");',
	"  return {",
	"    fetch: Effect.gen(function* () {",
	'      return HttpServerResponse.text("Hello, world!");',
	"    }),",
	"  };",
	"}));",
	"```",
	"Starter `alchemy.run.ts` (Cloudflare Worker + narrow Boat API key):",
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
	'  const boatKey = yield* Boat.ApiKey("SandboxKey", { actions: ["sandbox.create", "sandbox.read", "sandbox.delete-own", "exec"] });',
	"  return { url: worker.url, boatKey: boatKey.key };",
	"}));",
	"```",
	"Note: Boat's `full-sandbox` preset cannot create/resume/delete sandboxes — pass an explicit `actions` list instead.",
].join("\n");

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

/** `spacewrks__alchemy__connection__services`: key names (master keys and app service keys), never values. */
function services(here: Reference<typeof Workspace>) {
	return defineTool({
		name: "services",
		description:
			'Lists the configured Alchemy connection status and the NAMES (never values) of available master provisioning keys (e.g. CLOUDFLARE_API_TOKEN, BOAT_API_KEY) and app service keys (under /services, read in stacks with Config.Redacted("NAME")).',
		parameters: obj({}),
		structuredOutputSchema: obj({
			status: described(oneOf("unconnected", "connected", "failed"), "Whether Alchemy is connected to Infisical."),
			masterKeys: described(arr(str()), "Sorted names of provisioning master keys injected into Alchemy runs."),
			serviceKeys: described(arr(str()), "Sorted names of app service keys available via Config.Redacted."),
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
			"Previews what deploying an Alchemy stack would create, update, replace, or delete without changing any cloud resource. Runs the folder's own `node_modules/.bin/alchemy` with keys from Infisical and returns planned changes and cleaned output.",
		parameters: obj({
			folder: described(FolderPath, "Absolute path to the Alchemy project folder on this machine."),
			stage: described(StageName, "Stage name (lowercase letters, digits, '-' or '_', e.g. 'dev' or 'staging')."),
			config: opt(described(ConfigPath, "Optional relative entrypoint file (defaults to 'alchemy.run.ts').")),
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
			"Deploys an Alchemy stack for a stage using the folder's own `node_modules/.bin/alchemy`. Ordinary stacks deploy with no approval; on a protected stack, deletes or replacements wait for a person's approval. Returns public outputs (secrets shown as '<redacted>') and cleaned log.",
		parameters: obj({
			folder: described(FolderPath, "Absolute path to the Alchemy project folder on this machine."),
			stage: described(StageName, "Stage name (lowercase letters, digits, '-' or '_', e.g. 'dev' or 'prod')."),
			config: opt(described(ConfigPath, "Optional relative entrypoint file (defaults to 'alchemy.run.ts').")),
		}),
		structuredOutputSchema: obj({
			runId: RunId,
			stack: str(),
			stage: str(),
			status: oneOf("succeeded", "failed"),
			summary: str(),
			changes: arr(PlannedChange),
			outputs: described(str(), "JSON string of public stack outputs with every secret masked as '<redacted>'."),
			secretOutputs: described(arr(str()), "Output paths whose values are secrets (hidden from agents)."),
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
			"Destroys every resource in an Alchemy stack+stage using the folder's own `node_modules/.bin/alchemy`. Ordinary stacks destroy with no approval; a protected stack waits for a person's approval.",
		parameters: obj({
			folder: described(FolderPath, "Absolute path to the Alchemy project folder on this machine."),
			stage: described(StageName, "Stage name to destroy."),
			config: opt(described(ConfigPath, "Optional relative entrypoint file (defaults to 'alchemy.run.ts').")),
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
			"Lists currently deployed Alchemy stacks and stages, whether each is protected, its resources, its public outputs (secrets masked as '<redacted>'), and which output paths are secrets.",
		parameters: obj({}),
		structuredOutputSchema: obj({
			stacks: arr(
				obj({
					stack: str(),
					stage: str(),
					folder: str(),
					config: str(),
					protected: bool(),
					outputs: str(),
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
				return { block: "alchemy: the planned destructive changes changed after approval was requested." };
			}

			const settled = asked === undefined ? undefined : await api.readSignal(RequestSettled, asked.request, context);
			if (settled?.kind === "value") {
				return approved(settled.value) ? undefined : { block: refusal(settled.value) };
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
				return { block: refusal({ status: receipt.status }) };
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

function refusal({ status }: { status: string }): string {
	return `alchemy: protected stack change was not approved (${status}).`;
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
