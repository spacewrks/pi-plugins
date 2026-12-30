// The Alchemy server facet against a fake Infisical (the global `fetch` replaced) and a fake `alchemy` binary in a temp
// folder: the connection keeps the names of master and service keys and never a value, runs and stacks reach the state a
// person reads, a protected stack refuses an agent's delete or replacement without a person's approval, `StackSecrets`
// alone answers one stack's secret output, and no key value ever reaches state, a log, a result or an error — even when
// the fake alchemy prints every one of them.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import type { Ctx, IdOf, PiRoamPrincipal, Reference, RequestId } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, defineFacet, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { ids, type KindServer, kindServer, refused, within } from "@earendil-works/pi-roam/v1/testing";
import { ConnectionKind, type PlannedChange, type ProtectionCheck, StackSecrets } from "../contract.ts";
import { InfisicalError, openProject } from "../infisical.ts";
import { alchemyPlugin } from "../plugin.ts";
import alchemyServer from "../server.ts";
import { FAKE_PROJECT, FakeInfisical, REFUSAL_BODY } from "./fake-infisical.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** The sign-in a test makes: the fake's project slug and the client secret it alone accepts. */
const SIGN_IN = { project: FAKE_PROJECT, clientId: "an-id", clientSecret: "the-client-secret" };

/** A master key at `/` (the values are what no surface may show). */
const MASTER_KEY = "CLOUDFLARE_API_TOKEN";
const MASTER_VALUE = "the-cloudflare-token";
/** A service key under `/services`. */
const SERVICE_KEY = "BOAT_API_KEY";
const SERVICE_VALUE = "the-boat-key";
/** The public output a fake deploy writes. */
const URL_OUTPUT = "https://api.example.test";

/** The resource every fake deploy makes. */
const WORKER = { fqn: "MyApp/Worker", logicalId: "Worker", resourceType: "Cloudflare.Worker" } as const;
const CREATED: PlannedChange = { ...WORKER, action: "create" };
const DELETED: PlannedChange = { ...WORKER, action: "delete" };

/** What the vault holds, by token. */
const vault = new Map<string, Uint8Array>();

/** Pi's vault, in memory: the members this plugin uses (the real one needs a whole Pi). */
const VAULT = {
	name: "pi.secrets",
	facet: defineFacet((host) => {
		const unused = async (): Promise<never> => {
			throw new Error("not in this test");
		};
		host.serve(Secrets, () => ({
			put: async ({ value }) => {
				const token = `t${vault.size + 1}-${Math.random()}`;
				vault.set(token, value.slice());
				return token;
			},
			get: async ({ token }) => vault.get(token)!.slice(),
			keepOnly: async ({ tokens }) => {
				for (const token of vault.keys()) if (tokens?.includes(token) !== true) vault.delete(token);
				return null;
			},
			replace: unused,
			remove: unused,
			seal: unused,
			unseal: unused,
			stageRecoveryKey: unused,
			unstageRecoveryKey: unused,
		}));
	}),
};

/** A reference to the connection, as a holder of the kind gets it. */
type Connection = Reference<(typeof ConnectionKind)["contract"]>;

let k: KindServer<typeof ConnectionKind>;
let connection: IdOf<typeof ConnectionKind>;
let infisical: FakeInfisical;

/** The project folders a test made, removed after it. */
const folders: string[] = [];

beforeEach(async () => {
	vault.clear();
	infisical = new FakeInfisical();
	infisical.keys.set("BOAT_KEY", MASTER_VALUE);
	mock.method(globalThis, "fetch", infisical.fetch);
	k = await kindServer({ name: alchemyPlugin.name, root: ROOT, server: alchemyServer }, ConnectionKind, context, [
		VAULT,
	]);
	const { thing } = await k.host.get(OneThing, { kind: ConnectionKind.name }, context);
	// The one thing of this kind.
	connection = (await until(thing, (id) => id !== "", within("the connection", context))) as IdOf<
		typeof ConnectionKind
	>;
});
afterEach(async () => {
	await k.close();
	mock.restoreAll();
	for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

// The Infisical client on its own: `/` and `/services`, the folder a first service key makes, and what an error may say.

it("reads an empty /services before the folder exists, and master keys at /", async () => {
	const opened = await open();
	assert.deepEqual([...(await opened.readServices())], [], "no folder yet, no service keys");
	assert.deepEqual([...(await opened.read())], [["BOAT_KEY", MASTER_VALUE]]);
});

it("refuses a project it may not read, saying the status and nothing of the answer's body", async () => {
	const opened = await open();
	infisical.servicesReadStatus = 403;
	await assert.rejects(opened.readServices(), (error) => reasonOf(error, "noAccess"));
	infisical.servicesReadStatus = 401;
	await assert.rejects(opened.readServices(), (error) => reasonOf(error, "noAccess"));
	infisical.readStatus = 403;
	await assert.rejects(opened.read(), (error) => reasonOf(error, "noAccess"));
});

it("refuses a sign-in, a project lookup and a broken answer without repeating their bodies", async () => {
	infisical.signInStatus = 401;
	await assert.rejects(open(), (error) => reasonOf(error, "badSignIn"));
	infisical.signInStatus = undefined;
	infisical.projectStatus = 403;
	await assert.rejects(open(), (error) => reasonOf(error, "noAccess"));
	infisical.projectStatus = 500;
	await assert.rejects(open(), (error) => reasonOf(error, "unreachable"));
});

it("makes /services once and posts a new service key there, then patches it", async () => {
	const opened = await open();
	await opened.writeService(SERVICE_KEY, SERVICE_VALUE);

	const made = folderCalls();
	assert.equal(made.length, 1, "the folder was made once");
	assert.equal(made[0]!.method, "POST");
	assert.equal(made[0]!.body.name, "services", "the folder is named services");
	assert.equal(made[0]!.body.path, "/", "under the project's root");
	assert.equal(infisical.serviceKeys.get(SERVICE_KEY), SERVICE_VALUE);
	assert.deepEqual(
		writesTo(SERVICE_KEY).map((call) => [call.method, call.secretPath]),
		[["POST", "/services"]],
		"a new key is posted at /services",
	);

	await opened.writeService(SERVICE_KEY, "newer-service-value");
	assert.deepEqual(
		writesTo(SERVICE_KEY).map((call) => [call.method, call.secretPath]),
		[
			["POST", "/services"],
			["PATCH", "/services"],
		],
		"a key that is there is patched",
	);
	assert.equal(folderCalls().length, 1, "the folder it already knows is not made again");
	assert.equal(infisical.serviceKeys.get(SERVICE_KEY), "newer-service-value");
});

it("takes a /services folder that is already there (200, 201, 400 and 409 alike)", async () => {
	for (const status of [200, 201, 400, 409]) {
		// No folder known to the fake: the write must go through on the strength of the answer alone.
		infisical.servicesFolderExists = false;
		infisical.folderStatus = status;
		const opened = await open();
		await opened.writeService(SERVICE_KEY, `${SERVICE_VALUE}-${status}`);
		assert.equal(
			infisical.serviceKeys.get(SERVICE_KEY),
			`${SERVICE_VALUE}-${status}`,
			`a folder answering ${status}`,
		);
	}
	assert.equal(folderCalls().length, 4, "every write asked for the folder");
});

it("refuses a write it may not make without repeating what it sent or was answered", async () => {
	infisical.writeStatus = 403;
	const opened = await open();
	await assert.rejects(opened.writeService(SERVICE_KEY, SERVICE_VALUE), (error) => reasonOf(error, "noAccess"));
	await assert.rejects(opened.write(MASTER_KEY, MASTER_VALUE), (error) => reasonOf(error, "noAccess"));
});

it("answers unreachable for a network that fails, keeping the failure's own words out", async () => {
	const failing = (async () => {
		throw new Error(`socket closed while sending ${SIGN_IN.clientSecret}`);
	}) as unknown as typeof fetch;
	await assert.rejects(
		openProject({ clientId: SIGN_IN.clientId, clientSecret: SIGN_IN.clientSecret }, FAKE_PROJECT, failing),
		(error) => reasonOf(error, "unreachable"),
	);
});

// The connection on the server: what it keeps, what it writes, what it runs, and who may do which.

it("signs in and shows the keys' names alone", async () => {
	const ann = await admin();
	infisical.serviceKeys.set("AN_APP_SECRET", SERVICE_VALUE);
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await connect(ref, ctx);
		assert.deepEqual(ref.keys!.value, ["BOAT_KEY"]);
		assert.deepEqual(ref.serviceKeys!.value, ["AN_APP_SECRET"]);
		assertNoSecrets(JSON.stringify(reading(ref)), "the connection's state");
	});
});

it("keeps nothing of a refused sign-in", async () => {
	const ann = await admin();
	infisical.clientSecret = "another";
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await assert.rejects(ref.connect!(SIGN_IN, ctx), (error: Error) => !error.message.includes(SIGN_IN.clientSecret));
		assert.equal(ref.status!.value, "unconnected");
		assert.equal(vault.size, 0, "nothing was sealed in the vault");
	});
});

it("says why a check failed, and recovers", async () => {
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await connect(ref, ctx);
		infisical.clientSecret = "rotated";
		assert.equal(await ref.check!({}, ctx), false);
		await until(ref.problem!, (problem) => problem === "badSignIn", within("the problem", ctx));
		infisical.clientSecret = SIGN_IN.clientSecret;
		assert.equal(await ref.check!({}, ctx), true);
		await until(ref.status!, (status) => status === "connected", within("connected again", ctx));
	});
});

it("adds a key and replaces one", async () => {
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await connect(ref, ctx);
		await ref.setKey!({ name: MASTER_KEY, value: MASTER_VALUE }, ctx);
		await ref.setKey!({ name: "BOAT_KEY", value: "newer" }, ctx);
		await ref.connect!(SIGN_IN, ctx);
		assert.equal(vault.size, 1, "the sign-in it replaced is gone");
		await until(ref.keys!, (keys) => keys.length === 2, within("both keys", ctx));
		assert.deepEqual(ref.keys!.value, ["BOAT_KEY", MASTER_KEY], "sorted, each name once");
	});
	assert.deepEqual(Object.fromEntries(infisical.keys), { BOAT_KEY: "newer", [MASTER_KEY]: MASTER_VALUE });
	assert.deepEqual(
		writesTo(MASTER_KEY).map((call) => [call.method, call.secretPath]),
		[["POST", "/"]],
		"a master key is written at /",
	);
});

it("adds a service key under /services, kept sorted with the ones it found, and never a value", async () => {
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await connect(ref, ctx);
		assert.deepEqual(ref.serviceKeys!.value, [], "none yet");
		await ref.setServiceKey!({ name: SERVICE_KEY, value: SERVICE_VALUE }, ctx);
		await ref.setServiceKey!({ name: "AN_APP_ID", value: "the-app-id" }, ctx);
		await ref.setServiceKey!({ name: SERVICE_KEY, value: "newer" }, ctx);
		assert.deepEqual(ref.serviceKeys!.value, ["AN_APP_ID", SERVICE_KEY], "sorted, each name once");
		assertNoSecrets(JSON.stringify(reading(ref)), "the connection's state");
	});
	assert.deepEqual(
		writesTo(SERVICE_KEY).map((call) => [call.method, call.secretPath]),
		[
			["POST", "/services"],
			["PATCH", "/services"],
		],
	);
	assert.equal(infisical.serviceKeys.get(SERVICE_KEY), "newer");
});

it("plans, deploys, lists stacks and runs, reads a run's log, and destroys", async () => {
	const folder = await project();
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await connect(ref, ctx);

		const planned = await ref.plan!({ folder, stage: "dev" }, ctx);
		assert.equal(planned.status, "succeeded");
		assert.equal(planned.summary, "+1 create");
		assert.deepEqual(planned.changes, [CREATED]);
		assert.deepEqual(JSON.parse(planned.outputs), {}, "a plan has no outputs");

		const deployed = await ref.deploy!({ folder, stage: "dev" }, ctx);
		assert.equal(deployed.status, "succeeded", deployed.error);
		assert.equal(deployed.stack, "MyApp");
		assert.equal(deployed.summary, "+1 create");
		assert.deepEqual(deployed.changes, [CREATED]);
		assert.deepEqual(JSON.parse(deployed.outputs), { url: URL_OUTPUT, boatKey: "<redacted>" });
		assert.deepEqual(deployed.secretOutputs, ["boatKey"], "the output that is a secret is named, not shown");
		assertNoSecrets(JSON.stringify(deployed), "the deploy's answer");

		const [row] = await until(ref.stacks!, (rows) => rows.length === 1, within("the stack", ctx));
		assert.equal(row!.stack, "MyApp");
		assert.equal(row!.stage, "dev");
		assert.equal(row!.folder, folder);
		assert.equal(row!.config, "alchemy.run.ts");
		assert.equal(row!.protected, false);
		assert.deepEqual(row!.resources, [{ ...WORKER }]);
		assert.deepEqual(row!.secretOutputs, ["boatKey"]);
		assert.equal(row!.outputs, JSON.stringify({ url: URL_OUTPUT, boatKey: "<redacted>" }));
		assert.equal(row!.lastRunId, deployed.runId);
		assertNoSecrets(JSON.stringify(ref.stacks!.value), "the stacks");

		await until(ref.runs!, (rows) => rows.length === 2, within("both runs", ctx));
		assert.deepEqual(
			ref.runs!.value.map((run) => run.command),
			["deploy", "plan"],
			"newest first",
		);
		assert.equal(ref.runs!.value[0]!.who, "Ann");
		assert.equal(ref.runs!.value[0]!.status, "succeeded");

		const detail = await ref.readRun!({ id: deployed.runId }, ctx);
		assert.equal(detail.status, "succeeded");
		assert.ok(detail.log.includes("fake alchemy deploy stage dev"), detail.log);
		assertNoSecrets(JSON.stringify(detail), "the run's detail");
		assertNoSecrets(JSON.stringify(await ref.readRun!({ id: planned.runId }, ctx)), "the plan's detail");

		const destroyed = await ref.destroy!({ folder, stage: "dev" }, ctx);
		assert.equal(destroyed.status, "succeeded", destroyed.error);
		assert.deepEqual(destroyed.changes, [DELETED]);
		await until(ref.stacks!, (rows) => rows.length === 0, within("no stacks", ctx));
	});
});

it("lets an Admin and an Editor protect a deployed stack, never a Viewer", async () => {
	const folder = await deployed();
	const ed = await k.person("Ed");
	const vic = await k.person("Vic");
	await k.role(k.pi, k.pi, { kind: "person", person: vic.person }, "viewer");

	const ann = await admin();
	assert.equal((await protection(ann, folder)).protected, false, "deployed but ordinary");

	await k.holding(ed, k.pi, connection, async (ref, ctx) => {
		assert.equal(typeof ref.setProtected, "function", "an Editor may protect");
		assert.equal(await ref.setProtected!({ stack: "MyApp", stage: "dev", protected: true }, ctx), true);
	});
	assert.equal((await protection(ann, folder)).protected, true);

	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		assert.equal(await ref.setProtected!({ stack: "MyApp", stage: "dev", protected: false }, ctx), false);
		// A stack nobody deployed cannot be protected: there is nothing to guard.
		await refused(ref.setProtected!({ stack: "Nowhere", stage: "dev", protected: true }, ctx), "invalid");
	});
	assert.equal((await protection(ann, folder)).protected, false);

	// A Viewer sees the stacks and runs, and holds no `setProtected` at all.
	await k.holding(vic, k.pi, connection, async (ref) => {
		assert.equal(ref.setProtected, undefined, "a Viewer may not protect");
	});
	const granted = await k.granted(vic, k.pi, connection);
	assert.ok(!granted.includes("setProtected"), `a Viewer is not given setProtected: ${granted.join(", ")}`);
	assert.ok(!granted.includes("protect"), "a Viewer is not given protect");
});

it("never lets a session's agents protect a stack", async () => {
	const folder = await deployed();
	const session = ids.session("session-protect");
	await k.role(k.pi, connection, { kind: "agent", session }, "editor");

	const granted = await k.granted({ kind: "worker", session }, k.pi, connection);
	assert.ok(granted.includes("run"), `an agent may run: ${granted.join(", ")}`);
	assert.ok(!granted.includes("protect"), "the protect tick is for people alone");
	assert.ok(!granted.includes("setProtected"), "so an agent holds no setProtected");

	await k.holding({ kind: "worker", session }, k.pi, connection, async (ref) => {
		assert.equal(ref.setProtected, undefined, "the agent's reference has no setProtected");
	});
	assert.equal((await protection(await admin(), folder)).protected, false, "nothing protected it");
});

it("says what a protected stack's operations would destroy", async () => {
	const folder = await deployed();
	const ann = await admin();
	await k.holding(ann, k.pi, connection, (ref, ctx) => protect(ref, ctx));

	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		const destroying = await ref.checkProtection!({ folder, stage: "dev", operation: "destroy" }, ctx);
		assert.equal(destroying.protected, true);
		assert.equal(destroying.stack, "MyApp");
		assert.deepEqual(destroying.resources, [{ ...WORKER }]);
		assert.deepEqual(destroying.destructive, [DELETED], "every resource would go");

		for (const action of ["create", "update", "adopted", "noop", "replace", "delete", "orphaned"] as const) {
			await scenario(folder, { plan: [{ ...WORKER, action }], apply: [CREATED] });
			const checking = await ref.checkProtection!({ folder, stage: "dev", operation: "deploy" }, ctx);
			assert.equal(checking.protected, true);
			const destructive = action === "replace" || action === "delete" || action === "orphaned";
			assert.deepEqual(
				checking.destructive,
				destructive ? [{ ...WORKER, action }] : [],
				`a ${action} is ${destructive ? "" : "not "}destructive`,
			);
			assert.deepEqual(checking.resources, [{ ...WORKER }], "the deployed resources stay as they are");
			assertNoSecrets(JSON.stringify(checking), `the ${action} check`);
		}
	});
});

it("answers no protection for an ordinary stack, whatever a plan would delete", async () => {
	const folder = await deployed();
	await scenario(folder, { plan: [DELETED], apply: [CREATED] });
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		const destroying = await ref.checkProtection!({ folder, stage: "dev", operation: "destroy" }, ctx);
		assert.deepEqual([destroying.protected, destroying.destructive], [false, []]);
		const deploying = await ref.checkProtection!({ folder, stage: "dev", operation: "deploy" }, ctx);
		assert.deepEqual([deploying.protected, deploying.destructive], [false, []]);
	});
});

it("refuses an agent's destroy of a protected stack until a person decides", async () => {
	const folder = await deployed();
	const ann = await admin();
	await k.holding(ann, k.pi, connection, (ref, ctx) => protect(ref, ctx));
	const session = ids.session("session-destroy");
	await k.role(k.pi, connection, { kind: "agent", session }, "viewer");

	await k.holding({ kind: "worker", session }, k.pi, connection, async (ref, ctx) => {
		await refused(ref.destroy!({ folder, stage: "dev" }, ctx), "forbidden", "approvalRequired");
		await refused(
			ref.destroy!({ folder, stage: "dev", approval: "0199c0de-0000-7000-8000-000000000000" as RequestId }, ctx),
			"forbidden",
			"approvalRequired",
		);
	});
	assert.equal((await protection(ann, folder)).protected, true, "the stack is untouched");

	// The person holding it destroys it with no approval at all: their click is the decision.
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		const destroyed = await ref.destroy!({ folder, stage: "dev" }, ctx);
		assert.equal(destroyed.status, "succeeded", destroyed.error);
	});
	assert.deepEqual(
		[(await protection(ann, folder)).protected, (await protection(ann, folder)).resources],
		[false, []],
		"the stack is gone",
	);
});

it("refuses an agent's destructive deploy of a protected stack, and lets an ordinary one through", async () => {
	const folder = await deployed();
	const ann = await admin();
	await k.holding(ann, k.pi, connection, (ref, ctx) => protect(ref, ctx));
	const session = ids.session("session-deploy");
	await k.role(k.pi, connection, { kind: "agent", session }, "viewer");

	await scenario(folder, { plan: [DELETED], apply: [DELETED], destroy: [DELETED] });
	await k.holding({ kind: "worker", session }, k.pi, connection, async (ref, ctx) => {
		await refused(ref.deploy!({ folder, stage: "dev" }, ctx), "forbidden", "approvalRequired");
	});

	await scenario(folder, { plan: [CREATED], apply: [CREATED] });
	await k.holding({ kind: "worker", session }, k.pi, connection, async (ref, ctx) => {
		const deployed = await ref.deploy!({ folder, stage: "dev" }, ctx);
		assert.equal(deployed.status, "succeeded", "a create needs no approval");
	});
});

it("lets an agent destroy and deploy an ordinary stack with no approval", async () => {
	const folder = await deployed();
	const ann = await admin();
	const session = ids.session("session-ordinary");
	await k.role(k.pi, connection, { kind: "agent", session }, "viewer");
	await k.holding({ kind: "worker", session }, k.pi, connection, async (ref, ctx) => {
		const deployed = await ref.deploy!({ folder, stage: "dev" }, ctx);
		assert.equal(deployed.status, "succeeded", deployed.error);
		const destroyed = await ref.destroy!({ folder, stage: "dev" }, ctx);
		assert.equal(destroyed.status, "succeeded", destroyed.error);
	});
	assert.deepEqual((await protection(ann, folder)).resources, [], "the stack is gone, with no approval asked");
});

it("serves a deployed stack's secret output on the host alone", async () => {
	const folder = await deployed();
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		const [stack] = await until(ref.stacks!, (rows) => rows.length === 1, within("the stack", ctx));
		assert.equal(stack!.folder, folder, "the stack it deployed from");
		const secrets = await ctx.get(StackSecrets, {});
		try {
			assert.deepEqual(await secrets.readSecretOutput!({ stack: "MyApp", stage: "dev", output: "boatKey" }, ctx), {
				value: SERVICE_VALUE,
			});
			const missing = await rejection(
				secrets.readSecretOutput!({ stack: "MyApp", stage: "dev", output: "nope" }, ctx),
			);
			assert.equal(missing.code, "invalid", "an output the stack does not have is refused");
			assert.match(missing.message, /nope/);
			assertNoSecrets(missing.message, "the refusal");
			const undeployed = await rejection(
				secrets.readSecretOutput!({ stack: "Other", stage: "dev", output: "boatKey" }, ctx),
			);
			assert.equal(undeployed.code, "invalid", "an undeployed stack is refused");
			assert.match(undeployed.message, /not deployed/);
			assertNoSecrets(undeployed.message, "the refusal");
		} finally {
			secrets.release();
		}

		// Nowhere a person or an agent reads does the value appear: state, history, a run's log.
		assertNoSecrets(JSON.stringify(ref.stacks!.value), "the stacks");
		assertNoSecrets(JSON.stringify(ref.runs!.value), "the runs");
		for (const run of ref.runs!.value) {
			assertNoSecrets(JSON.stringify(await ref.readRun!({ id: run.id }, ctx)), `run ${run.id}`);
		}
	});
});

it("keeps every key value out of what it answers, even when alchemy prints them all", async () => {
	const folder = await project();
	const failing = await project({ exitCodes: { deploy: 1 }, reason: MASTER_VALUE });
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await connect(ref, ctx);
		await ref.setServiceKey!({ name: SERVICE_KEY, value: SERVICE_VALUE }, ctx);
		await ref.setKey!({ name: MASTER_KEY, value: MASTER_VALUE }, ctx);

		const planned = await ref.plan!({ folder, stage: "dev" }, ctx);
		const deployed = await ref.deploy!({ folder, stage: "dev" }, ctx);
		const broke = await ref.deploy!({ folder: failing, stage: "dev" }, ctx);
		assert.equal(broke.status, "failed", "a failed run answers, it does not throw");
		assert.match(broke.error, /REDACTED/, "the failure's own words are redacted");
		const destroyed = await ref.destroy!({ folder, stage: "dev" }, ctx);

		await until(ref.runs!, (rows) => rows.length === 4, within("all four runs", ctx));
		assert.deepEqual(
			ref.runs!.value.map((run) => [run.command, run.status]),
			[
				["destroy", "succeeded"],
				["deploy", "failed"],
				["deploy", "succeeded"],
				["plan", "succeeded"],
			],
		);
		const details = await Promise.all(ref.runs!.value.map((run) => ref.readRun!({ id: run.id }, ctx)));
		const everything = [
			reading(ref),
			ref.stacks!.value,
			ref.runs!.value,
			details,
			planned,
			deployed,
			broke,
			destroyed,
		];
		assertNoSecrets(JSON.stringify(everything), "everything the connection answers");
		assert.ok(JSON.stringify(details).includes("[REDACTED]"), "what alchemy printed is kept, redacted");
	});
});

it("lets a Viewer see it, not change it", async () => {
	const bob = await k.person("Bob");
	await k.role(k.pi, k.pi, { kind: "person", person: bob.person }, "viewer");
	assert.deepEqual(
		(await k.granted(bob, k.pi, connection)).filter((name) => ["connect", "check", "setKey", "edit"].includes(name)),
		[],
	);
});

// Helpers: signing in, deploying, protecting, and what a test may look for anywhere.

/** Ann, an Admin of Pi. */
async function admin(): Promise<PiRoamPrincipal & { kind: "person" }> {
	const ann = await k.person("Ann");
	await k.role(k.pi, k.pi, { kind: "person", person: ann.person }, "admin");
	return ann;
}

/** Opens the project through the fake's own `fetch`, as Infisical's client does on its own. */
function open() {
	return openProject(
		{ clientId: SIGN_IN.clientId, clientSecret: SIGN_IN.clientSecret },
		SIGN_IN.project,
		infisical.fetch,
	);
}

/** Signs the held connection in and waits until it says so. */
async function connect(ref: Connection, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	await ref.connect!(SIGN_IN, ctx);
	await until(ref.status!, (status) => status === "connected", within("connected", ctx));
}

/** Deploys `MyApp` at `dev` in a fresh project folder, as Ann; answers the folder. */
async function deployed(): Promise<string> {
	const folder = await project();
	await k.holding(await admin(), k.pi, connection, async (ref, ctx) => {
		await connect(ref, ctx);
		const run = await ref.deploy!({ folder, stage: "dev" }, ctx);
		assert.equal(run.status, "succeeded", run.error);
	});
	return folder;
}

/** Marks `MyApp` at `dev` protected. */
async function protect(ref: Connection, ctx: Ctx<PiRoamPrincipal>): Promise<void> {
	assert.equal(await ref.setProtected!({ stack: "MyApp", stage: "dev", protected: true }, ctx), true);
}

/** What a store read says about the folder's stack: a destroy check reads the row and runs nothing. */
function protection(person: PiRoamPrincipal, folder: string): Promise<ProtectionCheck> {
	return k.holding(person, k.pi, connection, (ref, ctx) =>
		ref.checkProtection!({ folder, stage: "dev", operation: "destroy" }, ctx),
	);
}

/** The connection's state, as a person holding it reads it. */
function reading(ref: Connection) {
	return {
		status: ref.status!.value,
		project: ref.project!.value,
		problem: ref.problem!.value,
		keys: ref.keys!.value,
		serviceKeys: ref.serviceKeys!.value,
	};
}

/** Writes `next` into `folder`, so the next run behaves as the test says. */
async function scenario(folder: string, next: Scenario): Promise<void> {
	await writeFile(join(folder, "fake-alchemy.json"), JSON.stringify(next), "utf8");
}

/** A project folder with a fake `alchemy`, its scenario, and an `alchemy.run.ts` naming `MyApp`. */
async function project(overrides: Scenario = {}): Promise<string> {
	const folder = await realpath(await mkdtemp(join(tmpdir(), "pi-alchemy-project-")));
	folders.push(folder);
	await mkdir(join(folder, "node_modules", ".bin"), { recursive: true });
	await writeFile(join(folder, "node_modules", ".bin", "alchemy"), ALCHEMY, { encoding: "utf8", mode: 0o755 });
	await scenario(folder, {
		plan: [CREATED],
		apply: [CREATED],
		destroy: [DELETED],
		outputs: { url: URL_OUTPUT, boatKey: SERVICE_VALUE },
		secretOutputs: ["boatKey"],
		...overrides,
	});
	await writeFile(join(folder, "alchemy.run.ts"), 'export default Alchemy.Stack("MyApp", {});\n', "utf8");
	return folder;
}

/** The calls the fake received that wrote secret `name`. */
function writesTo(name: string) {
	return infisical.calls.filter((call) => call.path === `/api/v4/secrets/${name}`);
}

/** The calls the fake received to make the `/services` folder. */
function folderCalls() {
	return infisical.calls.filter((call) => call.path === "/api/v2/folders");
}

/** Whether `error` is the plugin's own refusal with `reason`, saying nothing secret. */
function reasonOf(error: unknown, reason: string): boolean {
	assert.ok(error instanceof InfisicalError, `an Infisical error, not ${String(error)}`);
	assert.equal(error.reason, reason);
	assertNoSecrets(error.message, "the error");
	assert.ok(!error.message.includes(REFUSAL_BODY), "no response body reached the error");
	return true;
}

/** What `promise` is refused with. */
async function rejection(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
	try {
		await promise;
	} catch (error) {
		const failure = error as { code?: string; message?: string };
		return { code: failure.code ?? "", message: failure.message ?? String(error) };
	}
	return assert.fail("the call was not refused");
}

/** Asserts that no master key, service key, client secret or access token appears in `text`. */
function assertNoSecrets(text: string, where: string): void {
	for (const secret of [MASTER_VALUE, SERVICE_VALUE, SIGN_IN.clientSecret, infisical.accessToken]) {
		assert.ok(!text.includes(secret), `${where} carries no secret (${secret})`);
	}
}

/** What a test's fake `alchemy` changes and answers. */
type Scenario = {
	readonly stack?: string;
	readonly plan?: readonly PlannedChange[];
	readonly apply?: readonly PlannedChange[];
	readonly destroy?: readonly PlannedChange[];
	readonly outputs?: Readonly<Record<string, string>>;
	readonly secretOutputs?: readonly string[];
	readonly exitCodes?: Readonly<Record<string, number>>;
	readonly reason?: string;
};

/**
 * A fake `alchemy` for a project folder, run with no extension (so CommonJS): it reads `fake-alchemy.json` beside it for
 * what a plan, an apply and a destroy change, answers `state read ... /output` with the scenario's outputs (a secret
 * wrapped as `__redacted__` unless `--reveal`), prints every environment value it was given to stdout and stderr as a
 * chatty provider might, and exits with the scenario's code.
 */
const ALCHEMY = `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SAFE = new Set([
	"PATH", "TMPDIR", "LANG", "ALCHEMY_NO_TUI", "ALCHEMY_PLAIN", "NO_COLOR",
	"HOME", "USERPROFILE", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "PWD", "SHLVL", "_",
]);

const argv = process.argv.slice(2);
const command = argv[0] || "";
const scenario = JSON.parse(readFileSync(join(process.cwd(), "fake-alchemy.json"), "utf8"));
const flag = (name) => {
	const at = argv.indexOf(name);
	return at === -1 ? undefined : argv[at + 1];
};
const say = (text) => process.stdout.write(text + "\\n");
const values = Object.entries(process.env)
	.filter(([name]) => !SAFE.has(name))
	.map(([, value]) => value);
const leak = (where) => {
	for (const value of values) {
		process.stdout.write("stdout leak from " + where + ": " + value + "\\n");
		process.stderr.write("stderr leak from " + where + ": " + value + "\\n");
	}
};

if (command === "state") {
	const shown = {};
	const secret = scenario.secretOutputs || [];
	for (const [key, value] of Object.entries(scenario.outputs || {})) {
		shown[key] = secret.includes(key) && !argv.includes("--reveal") ? { __redacted__: value } : value;
	}
	say(JSON.stringify(shown));
	process.exit(0);
}

const changes =
	command === "plan" ? scenario.plan || [] : command === "destroy" ? scenario.destroy || [] : scenario.apply || [];
say(JSON.stringify({ kind: "event", data: { type: "stack.info", stack: scenario.stack || "MyApp" } }));
say(JSON.stringify({ kind: "log", level: "info", data: { message: "fake alchemy " + command + " stage " + flag("--stage") } }));
for (const change of changes) {
	say(JSON.stringify({
		kind: "event",
		data: {
			type: "plan.resource.completed",
			fqn: change.fqn,
			logicalId: change.logicalId || change.fqn,
			resourceType: change.resourceType,
			action: change.action,
		},
	}));
}
leak(command);
const code = (scenario.exitCodes || {})[command] || 0;
if (code !== 0) process.stderr.write("fake alchemy " + command + " failed: " + (scenario.reason || "a reason") + "\\n");
process.exit(code);
`;
