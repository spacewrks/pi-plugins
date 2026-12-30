// The Alchemy agent tools (`services`, `plan`, `deploy`, `destroy`, `stacks`) and the protected-stack approval gate, as
// a session's agent uses them. The `alchemy` every run calls is a fake executable in the project folder and Infisical is
// faked (the global fetch), so no cloud resource and no key value is ever touched; what the fake was given is checked,
// and no key value reaches an answer, a log or a transcript.
//
// Two tiers, because only a real session worker learns of a person's answer:
// - `testHarness`: a fresh agent's `api()` answer, scripts through code mode (services, plan, deploy, stacks, destroy)
//   and the gate's own guards. Its worker loads no sessions facet, so no settlement reaches it: a gated call parks there
//   and never wakes, which is why the answers are proved on the next tier.
// - `testServer` with a session the sessions plugin makes and a real forked worker (the test model's `callAnswer`): a
//   person's yes, no and decline, a plan that changed while the person looked, and the protection taken away.

import assert from "node:assert/strict";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Context,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type IdOf,
	type JsonValue,
	type PiRoamPrincipal,
	type Reference,
	Request,
	RequestInbox,
	type SessionId,
	sessionOf,
	sleep,
	type ThingId,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner as machineOwner,
	type PagePerson,
	person,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testModelProvider,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import type { ConversationView, EntryRecord } from "@earendil-works/pi-roam/v1/web";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { KindTools } from "@earendil-works/pi-roam/v1/worker/harness";
import { ConnectionKind } from "../contract.ts";
import { FakeInfisical } from "./fake-infisical.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

/** Every key value the fake Infisical holds: none may reach a tool's answer, a log or a stored row. */
const SECRETS = {
	cloudflare: "the-cloudflare-token",
	boat: "the-boat-key-value",
	openai: "the-openai-key",
	clientSecret: "the-client-secret",
} as const;

/** The stage every case works in. */
const STAGE = "dev";

/** The stack the fake project's `alchemy.run.ts` declares. */
const STACK = "MyApp";

/** A person's link to the server, as a browser's page has. */
type Link = Awaited<ReturnType<TestServer["client"]>>;

/** What a script hands back: the codemode tool's result, its output parsed when it is JSON. */
type Answer = { readonly isError: boolean; readonly text: string; readonly output?: JsonValue };

/** One planned change, as Alchemy's JSON log reports it. */
function change(action: "create" | "update" | "replace" | "delete"): object {
	return { fqn: `${STACK}/Worker`, logicalId: "Worker", resourceType: "cloudflare.Worker", action };
}

describe("what a fresh agent is told", () => {
	let world: HarnessWorld;

	beforeEach(async () => {
		world = await harnessWorld();
	});
	afterEach(async () => {
		await closeHarnessWorld(world);
	});

	it("gives the whole starter project and every tool's rules in one api() answer", async () => {
		const answer = await script(world, 'return await api("spacewrks__alchemy__connection");');
		assert.equal(answer.isError, false, answer.text);
		const text = answer.text;
		// The packages, at the versions that work together, and how they are installed.
		for (const needed of [
			"alchemy@2.0.0-beta.88",
			"@alchemy.run/cloudflare@2.0.0-beta.88",
			"@alchemy.run/boat@2.0.0-beta.88",
			"effect@4.2.0",
			"@effect/platform-node@4.2.0",
			"/home/pete/.bun/bin/bun install",
			"npm install",
		])
			assert.ok(text.includes(needed), `api() says ${needed}`);
		// The starter files whole: a Worker of its own, the state store, the text response.
		for (const needed of [
			"worker.ts",
			"alchemy.run.ts",
			'Cloudflare.Worker("Api", { main: import.meta.url, url: true }',
			'HttpServerResponse.text("Hello, world!")',
			'Cloudflare.state({ workerName: "pi-alchemy-state" })',
			'Alchemy.Stack("MyApp"',
		])
			assert.ok(text.includes(needed), `api() shows ${needed}`);
		// The rules that bite: the Worker file's imports, service keys, Boat actions, stage names.
		for (const needed of [
			"never `alchemy` or Cloudflare.providers()/Cloudflare.state()",
			'Config.Redacted("NAME")',
			"Redacted.value(key)",
			'Boat.ApiKey("SandboxKey"',
			"full-sandbox",
			"^[a-z0-9][a-z0-9_-]*$",
		])
			assert.ok(text.includes(needed), `api() says ${needed}`);
		// Its instructions show inline: under the 400 characters past which api() only points at describeNamespace().
		assert.ok(text.includes("Copy the starter project in the services() description"), "the instructions show");
		assert.ok(!text.includes("(instructions: describeNamespace"), "nothing is left to describeNamespace()");
		// Every tool's whole description, not a first sentence cut with an ellipsis: the namespace fits code mode's cap.
		for (const tool of ["services", "plan", "deploy", "destroy", "stacks"])
			assert.ok(text.includes(`tools.spacewrks__alchemy__connection__${tool}(args: {`), `api() shows ${tool}`);
		assert.ok(!text.includes("…"), "no description is cut (the namespace is under code mode's 6000 characters)");
		// Every parameter says what it takes, beside its type.
		for (const note of ["Absolute path of the project folder", "Stage name: lowercase letters", "protected"])
			assert.ok(text.includes(note), `api() describes ${note}`);
		// The rule that decides a deploy, where an agent looks for it.
		assert.ok(text.includes("a protected stack's deletes, replacements or orphaned resources wait for a person's"));
	});

	it("declares one namespace of five tools, and a gate on deploy and destroy", async () => {
		const tools = await world.h.host.registry(KindTools, context);
		const entry = tools.value.get(ConnectionKind.name)?.value;
		assert.ok(entry !== undefined, "the kind's tools are declared");
		const objects = (await world.h.harness(context)).objects;
		assert.ok(objects !== undefined, "the session's objects are live");
		const declared = entry.tools(objects);
		assert.deepEqual(
			declared.map((tool) => tool.name).sort(),
			["deploy", "destroy", "plan", "services", "stacks"],
			"a fresh agent gets: services, plan, deploy, destroy, stacks",
		);
		for (const tool of declared) {
			assert.ok((tool.description ?? "").length > 20, `${tool.name} says what it does`);
			assert.ok(tool.structuredOutputSchema !== undefined, `${tool.name} answers a value a script reads`);
			if (tool.name === "services" || tool.name === "plan" || tool.name === "stacks")
				assert.equal(tool.replay, "safe", `${tool.name} is a read: it replays`);
			else assert.notEqual(tool.replay, "safe", `${tool.name} is a write: it never runs twice`);
		}
		// One line for the codemode section, and instructions short enough to show beside the tools.
		assert.ok(!entry.description.includes("\n"), "the namespace's line is one line");
		const instructions = entry.instructions ?? "";
		assert.ok(instructions.length > 0, "the namespace has instructions");
		assert.ok(
			instructions.length <= 400,
			`api() shows instructions up to 400 characters, not ${instructions.length}`,
		);
		assert.equal(entry.hooks?.length, 1, "one gate guards the tools");
	});

	it("passes a call to another tool, and one without a folder or stage, without asking", async () => {
		const tools = await world.h.host.registry(KindTools, context);
		const hook = tools.value.get(ConnectionKind.name)!.value.hooks![0]!.handlers as {
			beforeTool(call: object, api: never, context: Context): Promise<unknown>;
		};
		const api = {} as never;
		assert.equal(
			await hook.beforeTool({ id: "c1", name: "spacewrks__alchemy__connection__plan", arguments: {} }, api, context),
			undefined,
			"a plan never waits for a person",
		);
		assert.equal(
			await hook.beforeTool(
				{ id: "c2", name: "spacewrks__alchemy__connection__deploy", arguments: {} },
				api,
				context,
			),
			undefined,
			"a deploy with no folder or stage is the tool's own refusal, not the gate's",
		);
	});
});

describe("an agent deploys, lists and destroys a stack", () => {
	let world: HarnessWorld;

	beforeEach(async () => {
		world = await harnessWorld();
	});
	afterEach(async () => {
		await closeHarnessWorld(world);
	});

	it("runs services, plan, deploy, stacks and destroy from one script, and shows no key value", async () => {
		await scenario(world.project, {
			plan: [change("create")],
			deploy: [change("create")],
			destroy: [change("delete")],
		});
		const answer = await script(world, scriptCalling(world.project));
		assert.equal(answer.isError, false, answer.text);
		const out = answer.output as Record<string, Record<string, unknown>>;

		// services: the key names, never a value.
		assert.equal(out.services!.status, "connected");
		assert.deepEqual(out.services!.masterKeys, ["BOAT_API_KEY", "CLOUDFLARE_API_TOKEN"]);
		assert.deepEqual(out.services!.serviceKeys, ["OPENAI_API_KEY"]);

		// plan: the changes a deploy would make, and a run of its own.
		assert.equal(out.planned!.status, "succeeded");
		assert.equal(out.planned!.stack, STACK);
		assert.equal(out.planned!.stage, STAGE);
		assert.deepEqual(out.planned!.changes, [change("create")]);
		assert.equal(out.planned!.summary, "+1 create");

		// deploy: it succeeded, the public outputs are there and the secret one is masked.
		assert.equal(out.deployed!.status, "succeeded");
		assert.equal(out.deployed!.stack, STACK);
		assert.deepEqual(JSON.parse(out.deployed!.outputs as string), {
			url: "https://myapp.example.workers.dev",
			boatKey: "<redacted>",
		});
		assert.deepEqual(out.deployed!.secretOutputs, ["boatKey"]);
		assert.ok((out.deployed!.log as string).includes("[REDACTED]"), "the keys the fake echoed were scrubbed");

		// stacks: the one stack, unprotected, its secret output masked.
		const listed = out.stacks!.stacks as Record<string, unknown>[];
		assert.equal(listed.length, 1);
		assert.equal(listed[0]!.stack, STACK);
		assert.equal(listed[0]!.stage, STAGE);
		assert.equal(listed[0]!.folder, world.project);
		assert.equal(listed[0]!.protected, false);
		assert.deepEqual(JSON.parse(listed[0]!.outputs as string).boatKey, "<redacted>");
		assert.deepEqual(listed[0]!.secretOutputs, ["boatKey"]);

		// destroy: it says what it removed, the stack is gone, and an ordinary stack asked nobody.
		assert.equal(out.destroyed!.status, "succeeded");
		assert.deepEqual(out.destroyed!.changes, [change("delete")]);
		assert.deepEqual(out.after!.stacks, []);
		assert.equal(await unanswered(world.annClient), 0, "destroying an ordinary stack asks nobody");

		// Every key reached the run's environment, and none reached the transcript.
		const calls = await callsOf(world.project);
		assert.deepEqual(
			calls.find((call) => call.command === "deploy")!.env,
			{ CLOUDFLARE_API_TOKEN: true, BOAT_API_KEY: true, OPENAI_API_KEY: true, INFISICAL_TOKEN: true },
			"the master keys, the app service key and the Infisical token reach the run",
		);
		assertNoSecret(answer.text);
	});

	it("refuses a folder without an installed alchemy, saying what to do", async () => {
		const empty = await mkdtemp(join(tmpdir(), "pi-alchemy-empty-"));
		await writeFile(join(empty, "alchemy.run.ts"), "");
		try {
			const answer = await script(
				world,
				`return await tools.spacewrks__alchemy__connection__deploy({ folder: ${JSON.stringify(empty)}, stage: "${STAGE}" });`,
			);
			assert.equal(answer.isError, true);
			assert.ok(answer.text.includes("bun install or npm install"), answer.text);
		} finally {
			await rm(empty, { recursive: true, force: true });
		}
	});

	it("answers a failed run as failed, keeping the log and storing no stack", async () => {
		await scenario(world.project, {
			plan: [change("create")],
			deploy: [change("create")],
			fail: { deploy: { code: 1, cause: "the account may not create Workers" } },
		});
		const answer = await script(world, deployCode(world.project));
		assert.equal(answer.isError, false, answer.text);
		const run = answer.output as { status: string; error: string; log: string };
		assert.equal(run.status, "failed");
		assert.equal(run.error, "the account may not create Workers");
		assert.match(run.log, /\[plan\] create MyApp\/Worker/);
		const listed = await script(world, "return await tools.spacewrks__alchemy__connection__stacks({});");
		assert.deepEqual((listed.output as { stacks: unknown[] }).stacks, [], "a failed deploy stores no stack");
		assertNoSecret(answer.text);
	});

	it("deploys a protected stack's update without asking anybody", async () => {
		await scenario(world.project, { plan: [change("create")], deploy: [change("create")] });
		const first = await script(world, deployCode(world.project));
		assert.equal(first.isError, false, first.text);
		await protect(world.alchemy);
		await scenario(world.project, { plan: [change("update")], deploy: [change("update")] });
		const answer = await script(world, deployCode(world.project));
		assert.equal(answer.isError, false, answer.text);
		assert.equal((answer.output as { status: string }).status, "succeeded");
		assert.equal(await unanswered(world.annClient), 0, "nobody was asked");
		assert.equal(await deploys(world.project), 2, "it deployed");
	});
});

describe("the gate on a protected stack, woken by a person", () => {
	let world: SessionWorld;

	beforeEach(async () => {
		world = await sessionWorld();
		// The stack the cases protect, deployed by a person: an ordinary stack needs no approval.
		await scenario(world.project, { plan: [change("create")], deploy: [change("create")] });
		await asPerson(world.ownerClient, async (ctx) =>
			(await ctx.get(ConnectionKind.contract, { workspace: world.pi, thing: await connectionId(world.t) })).deploy!(
				{ folder: world.project, stage: STAGE },
				ctx,
			),
		);
	});
	afterEach(async () => {
		await closeSessionWorld(world);
	});

	it("deploys a protected stack's replacement once a person allows it", async () => {
		await protect(world.alchemy);
		await scenario(world.project, { plan: [change("replace")], deploy: [change("replace")] });
		const answered = send(world, deployCode(world.project));
		const request = await asked(world.ownerClient);
		const view = await askedView(world.ownerClient, request);
		assert.equal((view.input as { operation: string }).operation, "deploy");
		assert.deepEqual((view.input as { changes: unknown }).changes, [change("replace")]);
		await answer(world.ownerClient, request, { allow: true });
		assert.match(lastToolResult(await answered), /"status":"succeeded"/);
		assert.equal(await unanswered(world.ownerClient), 0);
		assert.equal(await deploys(world.project), 2, "the approved deploy ran");
	});

	it("refuses a protected stack's replacement a person answers no to", async () => {
		await protect(world.alchemy);
		await scenario(world.project, { plan: [change("replace")], deploy: [change("replace")] });
		const answered = send(world, deployCode(world.project));
		const request = await asked(world.ownerClient);
		await answer(world.ownerClient, request, { allow: false });
		assert.match(lastToolResult(await answered), /not approved \(resolved\), so nothing was changed/);
		assert.equal(await deploys(world.project), 1, "the refused call ran no deploy");
	});

	it("refuses a protected stack's replacement a person declines", async () => {
		await protect(world.alchemy);
		await scenario(world.project, { plan: [change("replace")], deploy: [change("replace")] });
		const answered = send(world, deployCode(world.project));
		const request = await asked(world.ownerClient);
		await asPerson(world.ownerClient, async (ctx) =>
			(await ctx.get(Request, { request: request as never })).decline!({ why: "not now" }, ctx),
		);
		assert.match(lastToolResult(await answered), /not approved \(declined\), so nothing was changed/);
		assert.equal(await deploys(world.project), 1, "the refused call ran no deploy");
	});

	it("refuses a change other than the one a person was shown", async () => {
		await protect(world.alchemy);
		await scenario(world.project, { plan: [change("replace")], deploy: [change("replace")] });
		const answered = send(world, deployCode(world.project));
		const request = await asked(world.ownerClient);
		// The plan changes while the person is looking at the old one.
		await scenario(world.project, { plan: [change("delete")], deploy: [change("delete")] });
		await answer(world.ownerClient, request, { allow: true });
		assert.match(lastToolResult(await answered), /are not the ones a person was asked about, so nothing was changed/);
		assert.equal(await deploys(world.project), 1, "the refused call ran no deploy");
	});

	it("destroys a protected stack once a person allows it", async () => {
		await protect(world.alchemy);
		await scenario(world.project, { destroy: [change("delete")] });
		const answered = send(world, destroyCode(world.project));
		const request = await asked(world.ownerClient);
		const view = await askedView(world.ownerClient, request);
		assert.equal((view.input as { operation: string }).operation, "destroy");
		await answer(world.ownerClient, request, { allow: true });
		assert.match(lastToolResult(await answered), /"status":"succeeded"/);
		await until(world.alchemy.stacks!, (rows) => rows.length === 0, within("the stack gone", context));
	});

	it("goes ahead once the protection is gone while it waits, withdrawing its question", async () => {
		await protect(world.alchemy);
		await scenario(world.project, { plan: [change("replace")], deploy: [change("replace")] });
		const answered = send(world, deployCode(world.project));
		const request = await asked(world.ownerClient);
		// A person takes the protection away, then answers a question that no longer decides anything.
		await protect(world.alchemy, false);
		await answer(world.ownerClient, request, { allow: false });
		assert.match(lastToolResult(await answered), /"status":"succeeded"/);
		assert.equal(await deploys(world.project), 2, "the deploy ran, though the answer was no");
	});
});

/** One case's world on the harness tier: a server, a session's worker in this process, a project, the connection. */
type HarnessWorld = {
	readonly t: TestServer;
	readonly h: TestHarness;
	readonly plugin: string;
	readonly project: string;
	readonly pi: WorkspaceId;
	/** Ann, an Admin of Pi and of the session: she signs in, protects a stack and answers requests. */
	readonly ann: PagePerson;
	readonly annClient: Link;
	readonly alchemy: Reference<typeof ConnectionKind.contract>;
};

/** One case's world on the session tier: the same, with a real session the sessions plugin makes. */
type SessionWorld = {
	readonly t: TestServer;
	readonly plugin: string;
	readonly project: string;
	readonly pi: WorkspaceId;
	/** The machine's owner: an Admin of Pi, who deploys, protects and answers. */
	readonly owner: PagePerson;
	readonly ownerClient: Link;
	readonly alchemy: Reference<typeof ConnectionKind.contract>;
};

/** Starts a test server, a session's worker in this process, and the project the fake alchemy serves. */
async function harnessWorld(): Promise<HarnessWorld> {
	const plugin = await pluginCopy();
	const project = await projectFolder();
	fakeInfisical();
	const t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER] }, context);
	const h = await testHarness(t, { plugins: [plugin] }, context);
	const pi = await t.host.root(async (ctx) => (await thingsStore(t.host, ctx)).pi, context);
	const ann = await person(t, { name: "Ann", in: [pi, h.workspace], role: "admin" }, context);
	const annClient = await t.client(ann, context);
	const alchemy = await signedIn(t, annClient, pi);
	return { t, h, plugin, project, pi, ann, annClient, alchemy };
}

/** Starts a test server without a session: each case makes the session its script needs. */
async function sessionWorld(): Promise<SessionWorld> {
	const plugin = await pluginCopy();
	const project = await projectFolder();
	fakeInfisical();
	const t = await testServer({ plugins: [plugin, TEST_MODEL_PROVIDER], idleMs: 60_000 }, context);
	const owner = await machineOwner(t, context);
	const pi = await t.host.root(async (ctx) => (await thingsStore(t.host, ctx)).pi, context);
	const ownerClient = await t.client(owner, context);
	const alchemy = await signedIn(t, ownerClient, pi);
	return { t, plugin, project, pi, owner, ownerClient, alchemy };
}

async function closeHarnessWorld(world: HarnessWorld): Promise<void> {
	try {
		await world.h.close(context);
	} finally {
		await closeSessionWorld(world);
	}
}

async function closeSessionWorld(world: { t: TestServer; plugin: string; project: string }): Promise<void> {
	try {
		await world.t.close(context);
	} finally {
		mock.restoreAll();
		await rm(world.plugin, { recursive: true, force: true });
		await rm(world.project, { recursive: true, force: true });
	}
}

/** Fakes Infisical through the global fetch, which the server's own calls use. */
function fakeInfisical(): FakeInfisical {
	const infisical = new FakeInfisical();
	infisical.keys.set("CLOUDFLARE_API_TOKEN", SECRETS.cloudflare);
	infisical.keys.set("BOAT_API_KEY", SECRETS.boat);
	infisical.serviceKeys.set("OPENAI_API_KEY", SECRETS.openai);
	const real = globalThis.fetch;
	mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) =>
		String(input).startsWith("https://us.infisical.com/") ? infisical.fetch(input, init) : real(input, init),
	);
	return infisical;
}

/** The one Alchemy connection of Pi. */
async function connectionId(t: TestServer): Promise<IdOf<typeof ConnectionKind>> {
	const one = await t.host.get(OneThing, { kind: ConnectionKind.name }, context);
	try {
		return (await until(one.thing, (id) => id !== "", within("the connection", context))) as IdOf<
			typeof ConnectionKind
		>;
	} finally {
		one.release();
	}
}

/** The Alchemy connection at Pi, held as `client`'s person and signed in to the fake Infisical. */
async function signedIn(
	t: TestServer,
	client: Link,
	pi: WorkspaceId,
): Promise<Reference<typeof ConnectionKind.contract>> {
	const alchemy = await client.get(ConnectionKind.contract, { workspace: pi, thing: await connectionId(t) }, context);
	// The sign-in is kept in Pi's vault, which a fresh test server seeds in its first moment: until it is there, the
	// write answers `vault-failed`. A real vault failure outlasts these tries.
	for (let tries = 1; ; tries++) {
		try {
			await alchemy.connect!(
				{ project: "alchemy-master-keys", clientId: "an-id", clientSecret: SECRETS.clientSecret },
				context,
			);
			break;
		} catch (error) {
			const code = (error as { code?: string }).code ?? "";
			if (tries > 200 || !code.endsWith("vault-failed")) throw error;
			await sleep(50, context);
		}
	}
	await until(alchemy.status!, (status) => status === "connected", within("the connection", context));
	return alchemy;
}

/** Protects the deployed stack, or takes its protection away: only a person may. */
async function protect(alchemy: Reference<typeof ConnectionKind.contract>, yes = true): Promise<void> {
	assert.equal(await alchemy.setProtected!({ stack: STACK, stage: STAGE, protected: yes }, context), yes);
}

/** A script that deploys the stack, as an agent writes it. */
function deployCode(project: string): string {
	return `return await tools.spacewrks__alchemy__connection__deploy({ folder: ${JSON.stringify(project)}, stage: "${STAGE}" });`;
}

/** A script that destroys the stack and stage. */
function destroyCode(project: string): string {
	return `return await tools.spacewrks__alchemy__connection__destroy({ folder: ${JSON.stringify(project)}, stage: "${STAGE}" });`;
}

/** One script calling every tool in turn, answering each one's value. */
function scriptCalling(project: string): string {
	return `const args = { folder: ${JSON.stringify(project)}, stage: "${STAGE}" };
	const services = await tools.spacewrks__alchemy__connection__services({});
	const planned = await tools.spacewrks__alchemy__connection__plan(args);
	const deployed = await tools.spacewrks__alchemy__connection__deploy(args);
	const stacks = await tools.spacewrks__alchemy__connection__stacks({});
	const destroyed = await tools.spacewrks__alchemy__connection__destroy(args);
	const after = await tools.spacewrks__alchemy__connection__stacks({});
	return { services, planned, deployed, stacks, destroyed, after };`;
}

/** Runs `code` as the agent's script through code mode, and answers the codemode tool's result. */
async function script(world: HarnessWorld, code: string): Promise<Answer> {
	world.h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	const run = await world.h.ask("Go ahead.", context);
	assert.equal(run.status, "done");
	// The last one: the conversation keeps every earlier call's result too.
	const result = world.h
		.results()
		.filter((entry) => entry.tool === "codemode")
		.at(-1);
	assert.ok(result !== undefined, `a codemode result came back: ${JSON.stringify(world.h.results())}`);
	return parsed(result);
}

/** A tool result's text and its parsed output. */
function parsed(result: { isError: boolean; text: string }): Answer {
	const at = result.text.indexOf("Output:\n");
	const out = at === -1 ? undefined : result.text.slice(at + "Output:\n".length);
	let output: JsonValue | undefined;
	if (out !== undefined) {
		try {
			output = JSON.parse(out) as JsonValue;
		} catch {
			output = out as JsonValue;
		}
	}
	return { isError: result.isError, text: result.text, ...(output === undefined ? {} : { output }) };
}

/**
 * Makes the session `code`'s script needs: the test model answers one codemode call with it, then "Done.".
 * The owner's input goes to the session's main conversation.
 */
async function send(world: SessionWorld, code: string): Promise<ConversationView> {
	const provider = await testModelProvider(
		world.t,
		{ workspace: world.pi, by: world.owner, script: [callAnswer("codemode", { code }), "Done."] },
		context,
	);
	const session = await asServer(world, async (ctx) => {
		const things = await ctx.get(Things, {});
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: world.pi, name: "Deploys", input: { model }, by: { kind: "person", person: world.owner.person } },
			ctx,
		);
		return sessionOf(made.workspace);
	});
	await asPerson(world.ownerClient, async (ctx) => {
		const feed = await mainOf(session, ctx);
		await withTicks(feed, "send")!.submit({ parts: ["Go ahead."], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});
	return asPerson(world.ownerClient, async (ctx) => {
		const read = withTicks(await mainOf(session, ctx), "read")!;
		return (await until(read.view, (view) => answered(view as ConversationView | null), within("the answer", ctx)))!;
	}) as Promise<ConversationView>;
}

/** `session`'s main conversation, as the caller of `ctx` holds it. */
async function mainOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: row!.thing as ThingId });
	const main = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
	return ctx.get(AgentConversation, { session, conversation: main });
}

/** Waits for the approval request the parked call raised, as the person's Inbox lists it; its id. */
function asked(who: Link): Promise<string> {
	return who.root(async (ctx) => {
		const inbox = await ctx.get(RequestInbox, {});
		const watching = await inbox.revision.watch(ctx);
		try {
			for (;;) {
				const revision = inbox.revision.value;
				const [row] = (await inbox.actionablePage({ limit: 10 }, ctx)).rows;
				if (row !== undefined) return row.request as string;
				await until(inbox.revision, (now) => now !== revision, within("the approval request", ctx));
			}
		} finally {
			await watching.stop();
		}
	}, context);
}

/** The request `request` as `who` reads it. */
function askedView(who: Link, request: string) {
	return who.root(async (ctx) => {
		const ref = await ctx.get(Request, { request: request as never });
		return ref.read!({}, ctx);
	}, context);
}

/** Answers `request` as `who`: `{ allow }`. */
function answer(who: Link, request: string, result: { allow: boolean }) {
	return who.root(async (ctx) => {
		const ref = await ctx.get(Request, { request: request as never });
		return ref.answer!({ answer: result }, ctx);
	}, context);
}

/** How many requests `who` may answer now. */
function unanswered(who: Link): Promise<number> {
	return who.root(async (ctx) => (await ctx.get(RequestInbox, {})).count({}, ctx), context);
}

/** Runs `fn` as `who`'s person. */
function asPerson<T>(who: Link, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return who.root(fn, context);
}

/** Runs `fn` as the test server. */
function asServer<T>(world: SessionWorld, fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	return world.t.host.root(fn, context);
}

/** Whether a conversation's window holds the agent's final answer. */
function answered(view: ConversationView | null): boolean {
	return view?.entries.some((entry) => entry.kind === "pi.assistant" && textOf(entry) === "Done.") ?? false;
}

/** The text of the window's last tool result. */
function lastToolResult(view: ConversationView): string {
	const results = view.entries.filter((entry) => entry.kind === "pi.tool-result");
	const message = (results.at(-1) as EntryRecord | undefined)?.model?.[0];
	if (message?.role !== "toolResult") return "";
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** An answer's text: its message's text parts, joined. */
function textOf(entry: EntryRecord): string | undefined {
	const message = entry.model?.[0];
	if (message?.role !== "assistant") return undefined;
	return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** What the fake alchemy was called with, one line per invocation. */
async function callsOf(
	folder: string,
): Promise<{ at: number; command: string; stage: string; args: string; env: Record<string, boolean> }[]> {
	try {
		const log = await readFile(join(folder, "alchemy-calls.log"), "utf8");
		return log
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map((line) => JSON.parse(line));
	} catch {
		return [];
	}
}

/** How many times the fake alchemy ran a deploy so far. */
async function deploys(folder: string): Promise<number> {
	return (await callsOf(folder)).filter((call) => call.command === "deploy").length;
}

/** Asserts no key value is anywhere in `text`. */
function assertNoSecret(text: string): void {
	for (const [name, value] of Object.entries(SECRETS))
		assert.ok(!text.includes(value), `${name}'s value is nowhere in what the agent got`);
}

/** Writes the fake's script: which changes each command reports, its outputs, and how it fails. */
async function scenario(
	folder: string,
	said: { plan?: object[]; deploy?: object[]; destroy?: object[]; outputs?: object; revealed?: object; fail?: object },
): Promise<void> {
	await writeFile(
		join(folder, "alchemy-scenario.json"),
		JSON.stringify(
			{
				stack: STACK,
				outputs: { url: "https://myapp.example.workers.dev", boatKey: { __redacted__: true } },
				revealed: { url: "https://myapp.example.workers.dev", boatKey: { __redacted__: SECRETS.boat } },
				...said,
			},
			null,
			2,
		),
		"utf8",
	);
}

/** The plugin's own files in a folder of their own: a test server can't load the repository's package folder. */
async function pluginCopy(): Promise<string> {
	const copy = await mkdtemp(join(tmpdir(), "alchemy-plugin-"));
	for (const name of await readdir(ROOT))
		if (/\.(ts|tsx|json)$/.test(name) && name !== "package-lock.json") await cp(join(ROOT, name), join(copy, name));
	return copy;
}

/** A new project folder whose `node_modules/.bin/alchemy` is the fake. */
async function projectFolder(): Promise<string> {
	const folder = await mkdtemp(join(tmpdir(), "pi-alchemy-project-"));
	await writeFile(
		join(folder, "alchemy.run.ts"),
		`import * as Alchemy from "alchemy";\n\nexport default Alchemy.Stack("${STACK}", {});\n`,
		{ encoding: "utf8" },
	);
	await writeFile(join(folder, "package.json"), JSON.stringify({ name: "fake-app", private: true }, null, 2), "utf8");
	await mkdir(join(folder, "node_modules", ".bin"), { recursive: true });
	const bin = join(folder, "node_modules", ".bin", "alchemy");
	await writeFile(bin, FAKE_ALCHEMY, { encoding: "utf8" });
	await chmod(bin, 0o755);
	await scenario(folder, {});
	return folder;
}

/**
 * The fake `alchemy`: JSON log events as Alchemy writes them, the state read that answers the outputs, and every key
 * value it was given printed back, so a case can see the plugin scrub them.
 */
const FAKE_ALCHEMY = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const command = args[0];
const flag = (name) => {
  const at = args.indexOf(name);
  return at === -1 ? "" : (args[at + 1] ?? "");
};
const scenarioPath = join(process.cwd(), "alchemy-scenario.json");
const scenario = existsSync(scenarioPath) ? JSON.parse(readFileSync(scenarioPath, "utf8")) : {};
const names = ["CLOUDFLARE_API_TOKEN", "BOAT_API_KEY", "OPENAI_API_KEY", "INFISICAL_TOKEN"];
appendFileSync(join(process.cwd(), "alchemy-calls.log"), JSON.stringify({
  at: Date.now(),
  command,
  stage: flag("--stage"),
  args: args.join(" "),
  env: Object.fromEntries(names.map((name) => [name, typeof process.env[name] === "string" && process.env[name] !== ""])),
}) + "\\n");
const out = (kind, data) => process.stdout.write(JSON.stringify({ kind, data }) + "\\n");
if (command === "state") {
  process.stdout.write(JSON.stringify(args.includes("--reveal") ? (scenario.revealed ?? {}) : (scenario.outputs ?? {})) + "\\n");
  process.exit(0);
}
out("event", { type: "stack.info", stack: scenario.stack ?? "MyApp" });
for (const change of scenario[command] ?? []) out("event", { type: "plan.resource.completed", ...change });
for (const name of names) if (process.env[name]) process.stdout.write("env " + name + "=" + process.env[name] + "\\n");
const failure = (scenario.fail ?? {})[command];
if (failure) {
  process.stdout.write(JSON.stringify({ kind: "log", level: "error", data: { message: failure.message ?? "failed", cause: failure.cause ?? "" } }) + "\\n");
  process.exit(failure.code ?? 1);
}
process.exit(0);
`;
