// The interrupt on a session's worker with a scripted model and real shell commands: what goes on, what the model reads
// and when, and that a call nobody interrupts answers as without the plugin. An agent test: the rule is what reaches the
// model.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until, uuidv7 } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { conversationKey, type Location } from "@earendil-works/pi-roam/v1/harness";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import {
	builtInPlugin,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
	type FauxResponseStep,
	fauxAssistantMessage,
	fauxToolCall,
	InboxDoc,
	LiveDoc,
	ROOT_CONVERSATION_ID as ROOT_ID,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { interrupt } from "../interrupt.ts";
import { pluginCopy } from "./plugin-copy.ts";

const PLUGIN = pluginCopy(import.meta.url);

const MAIN = conversationKey(ROOT_ID);
const SHELL = [builtInPlugin("tools"), builtInPlugin("environments")];

let dir: string;
let t: TestServer;
let h: TestHarness;
let open: OpenHarness;
/** The user messages' texts of each request the model got. */
let asked: string[][];

async function start(plugins: readonly string[]): Promise<void> {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "pi-interrupt-work-")));
	t = await testServer({ plugins: [PLUGIN, TEST_MODEL_PROVIDER] }, context);
	const machine = await t.host.root(async (ctx) => {
		const { thing } = await ctx.get(OneThing, { kind: ThisDevice.name });
		return until(thing, (found) => found !== null, ctx);
	}, context);
	const location = { machine, folder: dir } as unknown as Location;
	h = await testHarness(t, { plugins: [...plugins, ...SHELL], location }, context);
	open = await h.harness(context);
	asked = [];
}
async function stop(): Promise<void> {
	try {
		await h?.close(context);
	} finally {
		await t?.close(context);
		rmSync(dir, { recursive: true, force: true });
	}
}
beforeEach(() => start([PLUGIN]));
afterEach(stop);

const toolUse = (...calls: ReturnType<typeof fauxToolCall>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });
/** A command that goes on until the test opens `gate`, then says what it read there. */
const shell = (gate: string) =>
	fauxToolCall("bash", {
		command: `echo begun; until [ -s ${join(dir, gate)} ]; do sleep 0.05; done; echo "read $(cat ${join(dir, gate)})"`,
	});
/** A script that does the same through its own calls; one a restart cut off (Pi runs no command twice) it makes again. */
const script = (gate: string) =>
	fauxToolCall("codemode", {
		code: `// Waits for ${gate}\nfor (;;) { const r = await tools.bash({ command: "sleep 0.05; cat ${join(dir, gate)} 2>/dev/null || true" }).catch(() => ({ output: "" })); if (r.output !== "") return "read " + r.output; }`,
	});
const openGate = (gate: string, text: string) => writeFileSync(join(dir, gate), text);
/** Whether a process of a command waiting for `gate` runs. */
function alive(gate: string): boolean {
	try {
		return execFileSync("pgrep", ["-f", join(dir, gate)]).length > 0;
	} catch {
		return false;
	}
}

/** Answers the model's requests with `steps`, noting what each request's user messages say. */
function respond(...steps: FauxResponseStep[]): void {
	h.respond(
		steps.map(
			(step): FauxResponseStep =>
				(request, options, state, model) => {
					asked.push(
						request.messages
							.filter(({ role }) => role === "user")
							.map(({ content }) => (typeof content === "string" ? content : JSON.stringify(content))),
					);
					return typeof step === "function" ? step(request, options, state, model) : step;
				},
		),
	);
}

async function send(text: string, whenBusy: "steer" | "followUp" = "steer") {
	const { person, name } = await owner(t, context);
	const author = { kind: "person", person, name } as const;
	const id = await open.submit(MAIN, { text, requestId: uuidv7(), author, whenBusy }, context);
	return (await open.durable.submission(id, context))!;
}

async function eventually(what: string, holds: () => boolean | Promise<boolean>): Promise<void> {
	const end = Date.now() + 20_000;
	while (!(await holds())) {
		assert.ok(Date.now() < end, `never: ${what}`);
		await new Promise((done) => setTimeout(done, 10));
	}
}
const live = () => open.durable.snapshot(LiveDoc, ROOT_ID, context);
const queued = async () => (await open.durable.snapshot(InboxDoc, ROOT_ID, context))?.items.length ?? 0;
const said = (text: string) => asked.at(-1)?.filter((each) => each.includes(text)).length ?? 0;

it("reads the steer at once while a script and a command go on, and each result comes once", async () => {
	respond(
		toolUse(script("a"), shell("b")),
		fauxAssistantMessage("Read it."),
		fauxAssistantMessage("One."),
		fauxAssistantMessage("Two."),
	);
	await send("Start.");
	await eventually("both run", () => alive("a") && alive("b"));
	const steer = await send("What's up?");
	await interrupt(open, MAIN, context);
	assert.equal((await steer.wait(context)).status, "done");
	assert.equal(said("What's up?"), 1);
	assert.deepEqual(
		h.results().map(({ isError, text }) => [isError, /^Still running/.test(text)]),
		[
			[false, true],
			[false, true],
		],
	);
	await eventually("the script goes on", () => alive("a"));
	assert.ok(alive("b"), "the command goes on");

	openGate("b", "from the shell");
	await eventually("the command's result", () => said("read from the shell") === 1);
	assert.equal(said("Background command"), 1, "its message, once");
	openGate("a", "from the script");
	await eventually("the script's result", () => said("read from the script") === 1);
	await open.durable.waitForIdle(context);
	assert.equal(asked.length, 4, "one request a result");
	assert.equal(said("read from the shell"), 1);
});

it("answers a call nobody interrupts as without the plugin", async () => {
	const calls = () =>
		toolUse(
			fauxToolCall("bash", { command: "echo out; echo err >&2" }),
			fauxToolCall("bash", { command: "echo partly; exit 3" }),
			fauxToolCall("bash", { command: "sleep 5", timeout: 0.2 }),
			fauxToolCall("bash", { command: "seq 1 30000" }),
			fauxToolCall("codemode", { code: 'text("one"); return (await tools.bash({ command: "exit 4" })).exitCode;' }),
			fauxToolCall("codemode", { code: 'throw new Error("boom")' }),
		);
	/** A result with what differs from run to run left out: times and temporary files. */
	const results = () =>
		h.results().map(({ text, ...rest }) => ({
			...rest,
			text: text.replace(/Wall time [\d.]+/, "Wall time").replace(/Full output: \S+/, "Full output"),
		}));
	respond(calls(), fauxAssistantMessage("Done."));
	assert.equal((await h.ask("Go.", context)).status, "done");
	const withPlugin = results();
	await stop();
	await start([]);
	respond(calls(), fauxAssistantMessage("Done."));
	await h.ask("Go.", context);
	assert.deepEqual(withPlugin, results());
	assert.equal(withPlugin.length, 6);
	assert.match(withPlugin[1]!.text, /partly[\s\S]*exited with code 3/);
});

it("stops the script and the command with a Stop while they are waited for", async () => {
	respond(toolUse(script("a"), shell("b")));
	await send("Start.");
	await eventually("both run", () => alive("a") && alive("b"));
	await (await open.durable.conversation(ROOT_ID, context))!.abort(context);
	await eventually("both stopped", () => !alive("a") && !alive("b"));
});

it("lists what is in the background and stops it, sending no result", async () => {
	let id = 0;
	respond(
		toolUse(shell("b")),
		(request) => {
			id = Number(/background as (\d+)/.exec(JSON.stringify(request.messages))![1]);
			return toolUse(fauxToolCall("codemode", { code: "return await tools.spacewrks__interrupt__list({});" }));
		},
		() =>
			toolUse(fauxToolCall("codemode", { code: `return await tools.spacewrks__interrupt__stop({ id: ${id} });` })),
		fauxAssistantMessage("Stopped."),
	);
	await send("Start.");
	await eventually("it runs", () => alive("b"));
	const steer = await send("Stop it.");
	await interrupt(open, MAIN, context);
	await eventually("the list", () => asked.length === 3);
	assert.match(h.results().at(-1)!.text, /"what": ?"echo begun[\s\S]*"output": ?"begun/);
	assert.equal((await steer.wait(context)).status, "done");
	assert.ok(!alive("b"));
	assert.equal(await queued(), 0);
	assert.equal(asked.length, 4);
});

it("resumes a script in the background after a restart, and its result comes", async () => {
	respond(toolUse(script("a")), fauxAssistantMessage("Read it."), fauxAssistantMessage("Got it."));
	await send("Start.");
	await eventually("it runs", () => alive("a"));
	const steer = await send("What's up?");
	await interrupt(open, MAIN, context);
	await steer.wait(context);
	await h.restart(context);
	open = await h.harness(context);
	await open.ready(context);
	open.durable.resume();
	openGate("a", "after the restart");
	await eventually("the result", () => said("read after the restart") === 1);
});

it("cuts off a reply being written, and the next run reads the steer once", async () => {
	respond(
		(_request, options) =>
			new Promise((_done, reject) => {
				options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
			}),
		fauxAssistantMessage("Read it."),
	);
	await send("Write a long story.");
	await eventually("the request", () => asked.length === 1);
	const steer = await send("Shorter, please.");
	await interrupt(open, MAIN, context);
	assert.equal((await steer.wait(context)).status, "done");
	assert.equal(asked.length, 2);
	assert.equal(said("Shorter, please."), 1);
	assert.equal(await queued(), 0);
	assert.equal((await live())?.runFailure, undefined);
});

it("pressed twice at once, interrupts once: the run that reads the steer is left alone", async () => {
	respond(toolUse(shell("b")), fauxAssistantMessage("Read it."));
	await send("Start.");
	await eventually("it runs", () => alive("b"));
	const steer = await send("What's up?");
	await Promise.all([interrupt(open, MAIN, context), interrupt(open, MAIN, context)]);
	assert.equal((await steer.wait(context)).status, "done");
	assert.equal(asked.length, 2);
	assert.ok(alive("b"));
});

it("leaves the work alone when only a follow-up waits", async () => {
	respond(toolUse(shell("b")));
	await send("Start.");
	await eventually("it runs", () => alive("b"));
	await send("Afterwards, this.", "followUp");
	await interrupt(open, MAIN, context);
	assert.equal((await live())?.tools?.[0]?.status, "running");
	assert.equal(await queued(), 1);
	await (await open.durable.conversation(ROOT_ID, context))!.abort(context);
});
