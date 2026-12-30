// The Alchemy server facet: manages the Infisical connection (master keys at `/`, service keys at `/services`),
// serves `AlchemyStore` (run history and deployed stacks), serves `StackSecrets` (server-only secret output reader),
// registers `AlchemyApproval`, enforces protected-stack approval on destructive operations, and recovers in-flight
// detached runs across plugin reloads and Pi restarts.

import {
	arr,
	type Ctx,
	defineFacet,
	forbidden,
	invalid,
	type JsonValue,
	obj,
	type PiRoamPrincipal,
	type Reference,
	type RequestId,
	str,
	until,
} from "@earendil-works/pi-roam/v1";
import { OneThing, RequestOutcomeOf, serveRequestTypes, thingServer } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	AlchemyApproval,
	type ConnectionId,
	ConnectionKind,
	type PlannedChange,
	StackSecrets,
	Status,
} from "./contract.ts";
import { type Identity, InfisicalError, openProject, type Project } from "./infisical.ts";
import { messages } from "./messages.ts";
import { alchemyPlugin } from "./plugin.ts";
import {
	detectStackName,
	executeAlchemyRun,
	type KeyBundle,
	readStackSecretOutput,
	recoverRunningRuns,
	resolveTarget,
} from "./runner.ts";
import { AlchemyStore, serveStore } from "./store.ts";

/** Maximum runs exposed in reactive `runs` state (newest first). */
const RUNS_STATE_LIMIT = 100;

/** What is kept of the connection: `token` names the sign-in in Secrets (`""`: none), never the sign-in itself. */
const Kept = alchemyPlugin.thingValue(ConnectionKind, "sign-in", {
	version: 1,
	schema: obj({ status: Status, project: str(), token: str(), keys: arr(str()), problem: str() }),
	empty: { status: "unconnected", project: "", token: "", keys: [], problem: "" },
});

/** Sorted names of app service keys under `/services` in Infisical (separate from `Kept` so v1 sign-in stays intact). */
const ServiceKeys = alchemyPlugin.thingValue(ConnectionKind, "service-keys", {
	version: 1,
	schema: arr(str()),
	empty: [],
});

export default defineFacet((host, facetSelf) => {
	serveStore(host);
	serveRequestTypes(facetSelf, [AlchemyApproval]);

	// Track background recovery watchers so we keep references cleanly until they settle.
	const recoveryWatchers = new Set<Promise<unknown>>();

	// Server-only contract for other plugins (e.g. sandbox plugin reading a Boat key).
	host.serve(StackSecrets, (_params, self) => {
		const store = self.get(AlchemyStore, {});
		const secrets = self.get(Secrets, {});
		return {
			readSecretOutput: async ({ stack, stage, output }, ctx) => {
				const one = await ctx.get(OneThing, { kind: ConnectionKind.name });
				const connection = (await until(one.thing, (id) => id !== "", ctx)) as ConnectionId;
				const deployed = await store.getStack({ connection, stack, stage }, ctx);
				if (deployed === null) {
					throw invalid("args", `alchemy: stack ${stack} (${stage}) is not deployed`);
				}
				// This object is not the connection's own, so it reads the kept sign-in through its owner (`Kept.at` is
				// a factory's alone).
				const { token, project } = await keptSignIn(connection, ctx);
				if (token === "") {
					throw invalid("args", "alchemy: not connected", { message: messages.message("notConnected") });
				}
				const bundle = await loadKeyBundle(secrets, connection, token, project, ctx);
				const value = await readStackSecretOutput({
					folder: deployed.folder,
					config: deployed.config,
					stack: deployed.stack,
					stage: deployed.stage,
					output,
					keys: bundle,
				});
				return { value };
			},
		};
	});

	thingServer(host, ConnectionKind, {
		values: [Kept, ServiceKeys],
		implement: ({ thing, self }) => {
			const kept = Kept.at(self, thing);
			const serviceKeys = ServiceKeys.at(self, thing);
			const secrets = self.get(Secrets, {});
			const store = self.get(AlchemyStore, {});

			const stacksQuery = self.liveQuery(store.stacks.ofConnection, { connection: thing }, { first: 500 });
			const runsQuery = self.liveQuery(store.runs.ofConnection, { connection: thing }, { first: RUNS_STATE_LIMIT });

			// Recover any runs left in `running` state from before a plugin reload or Pi restart.
			self.open(
				async (ctx) => {
					await recoverRunningRuns(store, ctx, recoveryWatchers);
					return null;
				},
				() => {},
			);

			/** Opens the Infisical project using the sign-in kept in Pi's vault. */
			const open = async (ctx: Ctx<PiRoamPrincipal>): Promise<{ project: Project; identity: Identity }> => {
				const { token, project: slug } = kept.value.value;
				if (token === "")
					throw invalid("args", "alchemy: not connected", { message: messages.message("notConnected") });
				const identity = await readIdentity(secrets, thing, token, ctx);
				return { project: await openProject(identity, slug), identity };
			};

			/** Loads master keys, service keys, and fresh `INFISICAL_TOKEN` into a key bundle for the runner. */
			const bundleForRun = async (ctx: Ctx<PiRoamPrincipal>): Promise<KeyBundle> => {
				const { token, project: slug } = kept.value.value;
				if (token === "")
					throw invalid("args", "alchemy: not connected", { message: messages.message("notConnected") });
				return told(() => loadKeyBundle(secrets, thing, token, slug, ctx));
			};

			return {
				status: () => self.derive([kept.value], ([value]) => value.status),
				project: () => self.derive([kept.value], ([value]) => value.project),
				keys: () => self.derive([kept.value], ([value]) => value.keys),
				serviceKeys: () => serviceKeys.value,
				problem: () => self.derive([kept.value], ([value]) => value.problem),
				stacks: () => self.derive([stacksQuery], ([{ rows }]) => rows),
				runs: () => self.derive([runsQuery], ([{ rows }]) => rows),
				readRun: ({ id }, ctx) => store.readRun({ connection: thing, id }, ctx),
				connect: async ({ project, clientId, clientSecret }, ctx) => {
					const identity: Identity = { clientId: clientId.trim(), clientSecret: clientSecret.trim() };
					const { masterNames, serviceNames } = await told(async () => {
						const opened = await openProject(identity, project);
						const [masterMap, serviceMap] = await Promise.all([opened.read(), opened.readServices()]);
						return { masterNames: names(masterMap), serviceNames: names(serviceMap) };
					});
					const value = new TextEncoder().encode(JSON.stringify(identity));
					const token = await secrets.put({ thing, value }, ctx).finally(() => value.fill(0));
					await kept.update(() => ({ status: "connected", project, token, keys: masterNames, problem: "" }), ctx);
					await serviceKeys.update(() => serviceNames, ctx);
					// The sign-in it replaced, and any a stopped connect left.
					await secrets.keepOnly({ thing, tokens: [token] }, ctx);
					return null;
				},
				check: async (_args, ctx) => {
					const { token } = kept.value.value;
					try {
						const { project: opened } = await open(ctx);
						const [masterMap, serviceMap] = await Promise.all([opened.read(), opened.readServices()]);
						const masterNames = names(masterMap);
						const serviceNames = names(serviceMap);
						await kept.update(
							// Replaced meanwhile: the newer sign-in's word stands.
							(now) =>
								now.token === token ? { ...now, status: "connected", keys: masterNames, problem: "" } : now,
							ctx,
						);
						if (kept.value.value.token === token) {
							await serviceKeys.update(() => serviceNames, ctx);
						}
						return true;
					} catch (error) {
						if (!(error instanceof InfisicalError)) throw error;
						await kept.update(
							(now) => (now.token === token ? { ...now, status: "failed", problem: error.reason } : now),
							ctx,
						);
						return false;
					}
				},
				setKey: async ({ name, value }, ctx) => {
					await told(async () => (await open(ctx)).project.write(name, value.trim()));
					await kept.update((now) => ({ ...now, keys: [...new Set([...now.keys, name])].sort() }), ctx);
					return null;
				},
				setServiceKey: async ({ name, value }, ctx) => {
					await told(async () => (await open(ctx)).project.writeService(name, value.trim()));
					await serviceKeys.update((now) => [...new Set([...now, name])].sort(), ctx);
					return null;
				},
				setProtected: async ({ stack, stage, protected: value }, ctx) => {
					// The contract gives `protect` to people alone; a session's agents or other server code holding the
					// connection this way are refused here too.
					if (ctx.principal?.kind !== "person") {
						throw forbidden(`alchemy: only a person protects a stack (${stack}, ${stage})`);
					}
					return store.setProtected({ connection: thing, stack, stage, protected: value }, ctx);
				},
				checkProtection: async ({ folder, stage, config, operation }, ctx) => {
					const target = await resolveTarget(folder, config);
					const stackHint = await detectStackName(target.entrypoint);
					let existing = await store.findStack(
						{ connection: thing, folder: target.folder, config: target.config, stack: stackHint, stage },
						ctx,
					);
					// Dynamic stack name with no target match: if any stack on this stage is protected, plan first to learn
					// the real stack name so a renamed/copied folder cannot bypass protection.
					let prePlanned: Awaited<ReturnType<typeof executeAlchemyRun>> | undefined;
					if (
						existing === null &&
						stackHint === "" &&
						(await store.hasProtectedOnStage({ connection: thing, stage }, ctx))
					) {
						const bundle = await bundleForRun(ctx);
						prePlanned = await executeAlchemyRun({
							store,
							connection: thing,
							command: "plan",
							folder: target.folder,
							config: target.config,
							stage,
							who: whoOf(ctx.principal),
							keys: bundle,
							ctx,
						});
						if (prePlanned.status !== "succeeded") {
							throw invalid("args", `alchemy: protection check plan failed: ${prePlanned.error}`);
						}
						if (prePlanned.stack !== "") {
							existing = await store.getStack({ connection: thing, stack: prePlanned.stack, stage }, ctx);
						}
					}
					if (existing === null || !existing.protected) {
						return {
							protected: false,
							stack: existing?.stack ?? prePlanned?.stack ?? stackHint,
							stage,
							resources: existing?.resources ?? [],
							destructive: [],
						};
					}
					if (operation === "destroy") {
						const destructive: PlannedChange[] = existing.resources.map((r) => ({
							...r,
							action: "delete",
						}));
						return {
							protected: true,
							stack: existing.stack,
							stage,
							resources: existing.resources,
							destructive,
						};
					}
					// For deploy on a protected stack, run a non-mutating plan to see if any resource would be deleted or replaced.
					const planned =
						prePlanned ??
						(await executeAlchemyRun({
							store,
							connection: thing,
							command: "plan",
							folder: target.folder,
							config: target.config,
							stage,
							who: whoOf(ctx.principal),
							keys: await bundleForRun(ctx),
							ctx,
						}));
					if (planned.status !== "succeeded") {
						throw invalid("args", `alchemy: protection check plan failed: ${planned.error}`);
					}
					const destructive = planned.changes.filter(isDestructiveChange);
					return {
						protected: true,
						stack: planned.stack || existing.stack,
						stage,
						resources: existing.resources,
						destructive,
					};
				},
				plan: async ({ folder, stage, config }, ctx) => {
					const bundle = await bundleForRun(ctx);
					return executeAlchemyRun({
						store,
						connection: thing,
						command: "plan",
						folder,
						config,
						stage,
						who: whoOf(ctx.principal),
						keys: bundle,
						ctx,
					});
				},
				deploy: async ({ folder, stage, config, approval }, ctx) => {
					const target = await resolveTarget(folder, config);
					const stackHint = await detectStackName(target.entrypoint);
					let existing = await store.findStack(
						{ connection: thing, folder: target.folder, config: target.config, stack: stackHint, stage },
						ctx,
					);
					const bundle = await bundleForRun(ctx);

					// Server-side defense-in-depth for protected stacks: whoever is not the person deciding (a session's
					// agents, other server code) needs a settled single-use approval for a deletion or replacement.
					if (approvalNeeded(ctx)) {
						const needsPlanCheck =
							existing?.protected === true ||
							(existing === null &&
								stackHint === "" &&
								(await store.hasProtectedOnStage({ connection: thing, stage }, ctx)));
						if (needsPlanCheck) {
							const planned = await executeAlchemyRun({
								store,
								connection: thing,
								command: "plan",
								folder: target.folder,
								config: target.config,
								stage,
								who: whoOf(ctx.principal),
								keys: bundle,
								ctx,
							});
							if (planned.status !== "succeeded") {
								throw invalid("args", `alchemy: protected stack plan failed before deploy: ${planned.error}`);
							}
							if (existing === null && planned.stack !== "") {
								existing = await store.getStack({ connection: thing, stack: planned.stack, stage }, ctx);
							}
							if (existing?.protected === true) {
								const destructive = planned.changes.filter(isDestructiveChange);
								if (destructive.length > 0) {
									await assertApproved(store, thing, approval, "deploy", existing.stack, stage, ctx);
								}
							}
						}
					}

					return executeAlchemyRun({
						store,
						connection: thing,
						command: "deploy",
						folder: target.folder,
						config: target.config,
						stage,
						who: whoOf(ctx.principal),
						keys: bundle,
						ctx,
					});
				},
				destroy: async ({ folder, stage, config, approval }, ctx) => {
					const target = await resolveTarget(folder, config);
					const stackHint = await detectStackName(target.entrypoint);
					let existing = await store.findStack(
						{ connection: thing, folder: target.folder, config: target.config, stack: stackHint, stage },
						ctx,
					);
					const bundle = await bundleForRun(ctx);

					// Server-side defense-in-depth: an agent (or other server code) destroying a protected stack needs a
					// person's settled single-use approval.
					if (approvalNeeded(ctx)) {
						if (
							existing === null &&
							stackHint === "" &&
							(await store.hasProtectedOnStage({ connection: thing, stage }, ctx))
						) {
							const planned = await executeAlchemyRun({
								store,
								connection: thing,
								command: "plan",
								folder: target.folder,
								config: target.config,
								stage,
								who: whoOf(ctx.principal),
								keys: bundle,
								ctx,
							});
							if (planned.status !== "succeeded") {
								throw invalid("args", `alchemy: protected stack check failed before destroy: ${planned.error}`);
							}
							if (planned.stack !== "") {
								existing = await store.getStack({ connection: thing, stack: planned.stack, stage }, ctx);
							}
						}
						if (existing?.protected === true) {
							await assertApproved(store, thing, approval, "destroy", existing.stack, stage, ctx);
						}
					}

					return executeAlchemyRun({
						store,
						connection: thing,
						command: "destroy",
						folder: target.folder,
						config: target.config,
						stage,
						who: whoOf(ctx.principal),
						keys: bundle,
						ctx,
					});
				},
			};
		},
	});
});

/**
 * Reads what a connection keeps (`Kept`) from server code that is not the connection's own object: its token names the
 * sign-in in the vault and its project is the slug, both never part of any contract a page or an agent reaches.
 */
async function keptSignIn(
	connection: ConnectionId,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<{ token: string; project: string }> {
	const values = await ctx.get(Kept["~owner"].Store, {});
	try {
		// The store keeps each value as `{ value }` of the document's JSON; a value a kind never wrote is `empty`.
		const stored = await values.values.get(connection, ctx);
		const kept = (typeof stored === "object" && stored !== null ? stored.value : undefined) as
			| Readonly<Record<string, unknown>>
			| undefined;
		return {
			token: typeof kept?.token === "string" ? kept.token : "",
			project: typeof kept?.project === "string" ? kept.project : "",
		};
	} finally {
		values.release();
	}
}

/** Reads the saved Infisical machine identity from Pi's vault. */
async function readIdentity(
	secrets: Reference<typeof Secrets>,
	thing: ConnectionId,
	token: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<Identity> {
	return withSecret(
		secrets,
		{ thing, token },
		(bytes) => JSON.parse(new TextDecoder().decode(bytes)) as Identity,
		ctx,
	);
}

/** Loads master keys, service keys, and fresh `INFISICAL_TOKEN` for a run, collecting every secret value to redact. */
async function loadKeyBundle(
	secrets: Reference<typeof Secrets>,
	thing: ConnectionId,
	token: string,
	projectSlug: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<KeyBundle> {
	const identity = await readIdentity(secrets, thing, token, ctx);
	const opened = await openProject(identity, projectSlug);
	const [masterMap, serviceMap] = await Promise.all([opened.read(), opened.readServices()]);

	// Service keys first, then master keys so a service key can never shadow a provisioning master key.
	const envKeys: Record<string, string> = {};
	const secretValues = new Set<string>([identity.clientSecret, opened.accessToken]);

	for (const [k, v] of serviceMap) {
		envKeys[k] = v;
		secretValues.add(v);
	}
	for (const [k, v] of masterMap) {
		envKeys[k] = v;
		secretValues.add(v);
	}
	// Expose the fresh Infisical access token to Alchemy's Infisical provider when not already overridden.
	if (!("INFISICAL_TOKEN" in envKeys)) {
		envKeys.INFISICAL_TOKEN = opened.accessToken;
	}

	return { envKeys, secretValues: [...secretValues] };
}

/**
 * Whether `ctx`'s caller must present a person's approval before a destructive change to a protected stack: everyone but
 * a person does. A person decides (their click is the decision); a session's agents and other server code act for
 * someone and must carry the approval a person settled.
 */
function approvalNeeded(ctx: Ctx<PiRoamPrincipal>): boolean {
	return ctx.principal?.kind !== "person";
}

/** Whether a planned change deletes or replaces a resource. */
export function isDestructiveChange(change: PlannedChange): boolean {
	return change.action === "delete" || change.action === "replace" || change.action === "orphaned";
}

/** Maximum age of a settled approval that may authorize a destructive run (10 minutes). */
const APPROVAL_MAX_AGE_MS = 10 * 60_000;

/**
 * Verifies that `approval` names a fresh request a person settled with `{ allow: true }`, and consumes it atomically in
 * `AlchemyStore` so the same approval can never be replayed on another run. Anything else refuses without repeating what
 * the request was answered with.
 */
async function assertApproved(
	store: Reference<typeof AlchemyStore>,
	connection: ConnectionId,
	approval: RequestId | undefined,
	operation: "deploy" | "destroy",
	stack: string,
	stage: string,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<void> {
	const refusal = () =>
		forbidden(`alchemy: protected stack ${stack} (${stage}) requires a person's approval`, {
			message: messages.message("approvalRequired"),
		});
	if (approval === undefined) throw refusal();
	// A request that is gone (or that this Pi cannot answer for) approves nothing; asking must not fail differently.
	const ref = await ctx.get(RequestOutcomeOf, { request: approval }).catch(() => undefined);
	if (ref === undefined) throw refusal();
	let settledAt: number | undefined;
	try {
		const outcome = ref.outcome.value;
		if (outcome.kind === "resolved" && isAllowResult(outcome.result)) {
			settledAt = outcome.at;
		}
	} catch {
		// The outcome could not be read: treat it as no approval at all.
	} finally {
		ref.release();
	}
	if (settledAt === undefined || Date.now() - settledAt > APPROVAL_MAX_AGE_MS) throw refusal();
	const consumed = await store.consumeApproval({ connection, request: approval, operation, stack, stage }, ctx);
	if (!consumed) throw refusal();
}

function isAllowResult(result: JsonValue | undefined): boolean {
	return typeof result === "object" && result !== null && !Array.isArray(result) && result.allow === true;
}

/** Human-readable attribution of who ran a command. */
function whoOf(principal: PiRoamPrincipal | undefined): string {
	if (principal === undefined) return "unknown";
	if (principal.kind === "person") return principal.name || `person:${principal.person}`;
	if (principal.kind === "worker") return `agent:${principal.session}`;
	return "server";
}

/** The names of `keys`, sorted. */
function names(keys: ReadonlyMap<string, string>): string[] {
	return [...keys.keys()].sort();
}

/** Runs `work`, an Infisical refusal said in the person's words. */
async function told<T>(work: () => Promise<T>): Promise<T> {
	try {
		return await work();
	} catch (error) {
		if (error instanceof InfisicalError)
			throw invalid("args", error.message, { message: messages.message(error.reason) });
		throw error;
	}
}
