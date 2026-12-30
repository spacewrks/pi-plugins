// The whole way with real session workers: an agent's script searches and reads another session, and every boundary of
// Pi's (disabled at a place, Private, inbox by Private, archived, a role given and taken back) decides what it gets.
import assert from "node:assert/strict";
import { cp, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, afterEach, before, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type SessionId,
	sessionOf,
	type ThingId,
	until,
} from "@earendil-works/pi-roam/v1";
import { makeThing, makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	owner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	type TestThings,
	testHarness,
	testModelProvider,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { HeldThings } from "@earendil-works/pi-roam/v1/worker/harness";
import { RecallToolsKind } from "../contract.ts";
import { searchIndex } from "../index-file.ts";

const SOURCE = fileURLToPath(new URL("../", import.meta.url));
// A copy without `node_modules`: Pi Roam run from the plugin's own would refuse its contracts as unlisted packages.
let ROOT: string;
before(async () => {
	ROOT = await realpath(await mkdtemp(join(tmpdir(), "session-recall-")));
	await cp(SOURCE, ROOT, {
		recursive: true,
		filter: (path) => !["node_modules", ".git", "test"].includes(relative(SOURCE, path)),
	});
});
after(() => rm(ROOT, { recursive: true, force: true }));

let t: TestServer;
let h: TestHarness;
let things: TestThings;
let me: PagePerson;
let other: SessionId;

beforeEach(async () => {
	t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	h = await testHarness(t, { plugins: [ROOT] }, context);
	things = await thingsStore(t.host, context);
	me = await owner(t, context);
	const provider = await testModelProvider(
		t,
		{
			workspace: things.pi,
			by: me,
			script: [callAnswer("codemode", { code: 'return "tooloutput" + 42' }), "The walrus deploy is fixed."],
		},
		context,
	);
	other = await t.host.root(async (ctx) => {
		const { workspace } = await makeWorkspace(
			await ctx.get(Things, {}),
			SessionWorkspace,
			{
				workspace: things.pi,
				name: "Deploy notes",
				input: { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
				by: { kind: "person", person: me.person },
			},
			ctx,
		);
		const session = sessionOf(workspace);
		await (await ctx.get(SessionControl, { session })).send(
			{
				text: "Why does the walrus deploy fail?",
				author: { kind: "person", person: me.person, name: me.name },
				requestId: "first",
			},
			ctx,
		);
		return session;
	}, context);
	// Both messages are in Pi's own index: the other session's worker wrote them.
	await eventually(
		async () =>
			searchIndex(`${t.dataDir}/server/search.sqlite`, { query: "walrus", sessions: [other], limit: 9 }).length,
		(count: number) => count === 2,
	);
});
afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
	}
});

/** Asks `probe` again until `done`; the test's own time limit ends a wait that never does. */
async function eventually<T>(probe: () => Promise<T>, done: (value: T) => boolean): Promise<void> {
	while (!done(await probe())) await delay(20);
}

/** Adds session recall at Global as a person does, and waits until the agent holds it; answers its id. */
async function turnOn(): Promise<ThingId> {
	await t.host.root(
		async (ctx) =>
			makeThing(
				await ctx.get(Things, {}),
				RecallToolsKind,
				{
					workspace: things.pi,
					name: "Session recall",
					input: { disabled: [] },
					by: { kind: "person", person: me.person },
				},
				ctx,
			),
		context,
	);
	const held = (await until(
		await h.host.registry(HeldThings, context),
		(holding) => holding?.things.get(RecallToolsKind.name)?.at(-1)?.granted.has("use") === true,
		context,
	))!;
	return held.things.get(RecallToolsKind.name)!.at(-1)!.thing;
}

/** What script `code` returns to the agent, or its error's words. */
async function run(code: string): Promise<string> {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await h.ask("Go.", context)).status, "done");
	return h.results().at(-1)!.text;
}

const SEARCH = "tools.spacewrks__session_recall__tools__search";
const READ = "tools.spacewrks__session_recall__tools__read";
const jsonOf = (text: string) => JSON.parse(text.slice(text.indexOf("{")));

it("is off until a person adds it, and gone where a place disables it", async () => {
	assert.match(await run(`return await ${SEARCH}({ query: "walrus" })`), /does not exist|undefined|not a function/);
	const thing = await turnOn();
	assert.equal(jsonOf(await run(`return await ${SEARCH}({ query: "walrus" })`)).hits.length, 2);
	await things.setSwitch({ workspace: h.workspace, item: { kind: "thing", thing }, shown: false }, context);
	await until(
		await h.host.registry(HeldThings, context),
		(holding) => !holding?.things.get(RecallToolsKind.name)?.some((held) => held.thing === thing),
		context,
	);
	assert.match(await run(`return await ${SEARCH}({ query: "walrus" })`), /tools__search does not exist/);
});

it("finds a message in another session and reads around it, tool output only when asked", async () => {
	await turnOn();
	const found = jsonOf(await run(`return await ${SEARCH}({ query: "walrus fixed" })`));
	assert.deepEqual([found.hits.length, found.hits[0].session, found.hits[0].name], [1, other, "Deploy notes"]);
	assert.equal(found.hits[0].role, "assistant");
	assert.deepEqual(jsonOf(await run(`return await ${SEARCH}({ query: "deploy notes" })`)).named, [
		{ session: other, name: "Deploy notes" },
	]);

	const at = JSON.stringify({
		session: other,
		conversation: found.hits[0].conversation,
		entry: found.hits[0].entry,
	});
	const plain = await run(`return await ${READ}(${at})`);
	assert.match(plain, /Why does the walrus deploy fail\?/);
	assert.match(plain, /\[tool codemode\]/);
	assert.doesNotMatch(plain, /tooloutput42/);
	assert.match(await run(`return await ${READ}({ ...${at}, tools: true })`), /tooloutput42/);
});

it("pages without repeating or skipping an entry", async () => {
	await turnOn();
	const read = async (args: object) => jsonOf(await run(`return await ${READ}(${JSON.stringify(args)})`));
	const whole = await read({ session: other, limit: 50, tools: true });
	const seen: number[] = [];
	let entry: number | undefined;
	do {
		const page = await read({ session: other, limit: 1, tools: true, ...(entry && { entry, direction: "before" }) });
		seen.unshift(...page.entries.map((said: { entry: number }) => said.entry));
		entry = page.older;
	} while (entry !== undefined);
	assert.deepEqual(
		seen,
		whole.entries.map((said: { entry: number }) => said.entry),
	);
});

it("reaches neither a Private session nor an archived one, and says nothing about them", async () => {
	await turnOn();
	const query = `return await ${SEARCH}({ query: "walrus" })`;
	const read = `return await ${READ}({ session: "${other}" })`;
	await things.setPrivate({ workspace: other, private: true }, context);
	assert.deepEqual(jsonOf(await run(query)), { hits: [], named: [], searched: 0, more: false });
	assert.match(await run(read), /can't read session/);

	await things.setPrivate({ workspace: other, private: false }, context);
	assert.equal(jsonOf(await run(query)).hits.length, 2);
	await things.setArchived({ workspace: other, parent: things.pi, archived: true }, context);
	assert.equal(jsonOf(await run(query)).searched, 0);
	assert.match(await run(read), /can't read session/);
});

it("reads a Private session its agents have a role in, until the role is taken back", async () => {
	await turnOn();
	const by = { kind: "person", person: me.person } as const;
	await things.setPrivate({ workspace: other, private: true }, context);
	const party = { kind: "agent", session: h.session } as const;
	await things.setRole({ workspace: other, party, role: "viewer", source: by, by }, context);
	const query = `return await ${SEARCH}({ query: "walrus" })`;
	assert.equal(jsonOf(await run(query)).hits.length, 2);
	await things.unsetRole({ workspace: other, party }, context);
	assert.equal(jsonOf(await run(query)).searched, 0);
});
