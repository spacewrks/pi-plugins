// The button and the key in a whole page, against a session whose agent waits for a shell command. A full page: the
// key passes through the real composer, and the button's coming and going is the session's queue, live.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { ModelId } from "@earendil-works/pi-roam/v1/providers";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	BROWSER_SKIP,
	callAnswer,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	SHOTS,
	TEST_MODEL_PROVIDER,
	targetPath,
	testModelProvider,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginCopy } from "./plugin-copy.ts";

const PLUGIN = pluginCopy(import.meta.url);

const FIELD = "[data-composer-field] [contenteditable]";
const BUTTON = "[data-interrupt]";

let page: OpenedPage;
let dir: string;
beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "pi-interrupt-page-"));
	page = await openPage(
		{ plugins: [PLUGIN, TEST_MODEL_PROVIDER], as: owner, viewport: DESKTOP, colorScheme: "dark" },
		context,
	);
});
afterEach(async () => {
	openGate(); // nothing is left running
	await page?.close(context);
	rmSync(dir, { recursive: true, force: true });
});

/** Lets the agent's command end. */
const openGate = () => writeFileSync(join(dir, "gate"), "open");

/** Waits for the gate, saying so first. */
const waitForGate = () =>
	`echo waiting; until [ -e ${join(dir, "gate")} ]; do sleep 0.05; done; echo all $((40 + 2)) done`;
const SCRIPT = () => `// Test and publish
await tools.bash({ command: "echo linted" });
await tools.bash({ command: ${JSON.stringify(waitForGate())} });
return "published";`;

/** Opens a session whose agent makes `call`, which goes on until `openGate`, then answers `answers` in turn. */
async function busySession(
	call = callAnswer("bash", { command: waitForGate() }),
	answers = ["I read your message.", "I read the result."],
): Promise<void> {
	const { server, as } = page;
	const by = { kind: "person", person: as.person } as const;
	const path = await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const provider = await testModelProvider(server, { workspace: pi, by: as, script: [call, ...answers] }, ctx);
		const input = { model: { provider, model: "faux-1" as ModelId, thinking: "off" as const }, location: null };
		const { workspace } = await makeWorkspace(
			things,
			SessionWorkspace,
			{ workspace: pi, name: "Busy", input, by },
			ctx,
		);
		return targetPath([pi, workspace], { kind: "workspace", workspace });
	}, context);
	await page.open(path);
	await send("Start.");
	await page.browser.wait("/Running (echo waiting|a script)/.test(document.body.textContent)");
}

const { stringify } = JSON;
const shows = (text: string) => page.browser.wait(`document.body.textContent.includes(${stringify(text)})`);
const count = (selector: string) =>
	page.browser.evaluate<number>(`document.querySelectorAll(${stringify(selector)}).length`);
/** Waits until `selector` can be pressed; unlike `settled`, also with a mark in it that turns for as long as it runs. */
const visible = (selector: string) =>
	page.browser.wait(
		`(() => { const e = document.querySelector(${stringify(selector)}); if (e === null) return false; const r = e.getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return hit !== null && (e === hit || e.contains(hit)); })()`,
	);
const gone = (selector: string) => page.browser.wait(`document.querySelector(${stringify(selector)}) === null`);
const shot = (name: string) => page.browser.screenshot(`${SHOTS}${name}.png`);
const clean = () => assert.deepEqual([page.browser.errors, page.server.errors], [[], []]);

async function enter(modifiers = 0): Promise<void> {
	const key = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, modifiers };
	await page.browser.call("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...key });
	await page.browser.call("Input.dispatchKeyEvent", { type: "keyUp", ...key });
}
const ALT = 1;
const ALT_SHIFT = 1 | 8;

async function send(text: string, modifiers = 0): Promise<void> {
	await page.browser.type(FIELD, text);
	await enter(modifiers);
}

async function pick(mode: "queue" | "steer" | "interrupt"): Promise<void> {
	await page.browser.click("[data-interrupt-mode]");
	await page.browser.settled(`[data-interrupt-pick="${mode}"]`);
	if (mode === "queue") {
		await page.browser.wait(`document.getAnimations().every((a) => !(a instanceof CSSTransition))`); // faded in
		await shot("modes");
	}
	await page.browser.click(`[data-interrupt-pick="${mode}"]`);
	await page.browser.wait(`document.querySelector('[data-interrupt-mode="${mode}"]') !== null`);
	await gone("[data-interrupt-pick]");
}

const CHIP = "[data-interrupt-bar] button";
const ENTRY = (status: string) => `[data-interrupt-job][data-status="${status}"]`;

it(
	"reads a message at once by itself, and shows the command in both places until it ends",
	{ skip: BROWSER_SKIP },
	async () => {
		await busySession();
		assert.equal(await count(CHIP), 0, "nothing is in the background yet");
		await send("What's up?");
		await shows("I read your message.");
		await visible(CHIP);
		assert.match(await page.browser.text(CHIP), /In background.*1 command/);
		await visible(ENTRY("running"));
		assert.match(await page.browser.text(ENTRY("running")), /echo waiting.*Running in background.*waiting/);
		assert.equal(await count(BUTTON), 0, "nothing waits");
		await shot("command-running");
		openGate();
		await shows("I read the result.");
		await visible(ENTRY("finished"));
		assert.match(await page.browser.text(ENTRY("finished")), /Finished.*all 42 done/);
		await gone(CHIP);
		await shot("command-finished");
		clean();
	},
);

it("shows a script's steps and their output in its panel, live", { skip: BROWSER_SKIP }, async () => {
	await busySession(callAnswer("codemode", { code: SCRIPT() }));
	await send("What's up?");
	await shows("I read your message.");
	await visible(ENTRY("running"));
	await page.browser.wait(`/step 2/.test(document.querySelector('${ENTRY("running")}').textContent)`);
	assert.match(await page.browser.text(ENTRY("running")), /^Test and publish/);
	await page.browser.click(CHIP);
	await visible("[data-interrupt-list]");
	assert.match(await page.browser.text("[data-interrupt-list]"), /Test and publish/);
	await shot("list");
	await page.browser.escape();
	await gone("[data-interrupt-list]");
	await page.browser.click(ENTRY("running"));
	const panel = "[data-interrupt-panel]";
	await page.browser.wait(`document.querySelector('${panel}') !== null`);
	await page.browser.wait(`/echo linted.*waiting/s.test(document.querySelector('${panel}').textContent)`);
	await shot("script-running");
	openGate();
	await page.browser.wait(`document.querySelector('[data-interrupt-panel="finished"]') !== null`);
	await page.browser.wait(`/Output.*published/s.test(document.querySelector('${panel}').textContent)`);
	await shows("I read the result.");
	await shot("script-finished");
	clean();
});

it(
	"stops a job from the list, says so where it started, and tells Pi without a run",
	{ skip: BROWSER_SKIP },
	async () => {
		await busySession();
		await send("What's up?");
		await visible(CHIP);
		await page.browser.click(CHIP);
		await visible("[data-interrupt-list] li > button:last-of-type");
		await page.browser.click("[data-interrupt-list] li > button:last-of-type");
		await visible(ENTRY("stopped"));
		await gone(CHIP);
		await shot("stopped");
		assert.equal(await page.browser.evaluate('document.body.textContent.includes("I read the result.")'), false);
		clean();
	},
);

it(
	"in Steer mode shows the button while a message waits, and a press has it read",
	{ skip: BROWSER_SKIP },
	async () => {
		await busySession();
		await pick("steer");
		await page.browser.type(FIELD, "What's up?");
		assert.equal(await count(BUTTON), 0, "written, not sent");
		await enter();
		await page.browser.settled(BUTTON);
		await shows("Queued (steer)");
		await shot("steer-waiting");
		await page.browser.click(BUTTON);
		await shows("I read your message.");
		await gone(BUTTON);
		clean();
	},
);

it("in Steer mode sends what is written as an interrupt with the key", { skip: BROWSER_SKIP }, async () => {
	await busySession();
	await pick("steer");
	await send("What's up?", ALT_SHIFT);
	await shows("I read your message.");
	assert.equal((await page.browser.text(FIELD)).trim(), "", "sent, and no line added");
	clean();
});

it(
	"in Steer mode interrupts for the message that waits with the key, nothing written",
	{ skip: BROWSER_SKIP },
	async () => {
		await busySession();
		await pick("steer");
		await send("What's up?");
		await page.browser.settled(BUTTON);
		await enter(ALT_SHIFT);
		await shows("I read your message.");
		clean();
	},
);

it("in Queue mode lets a message wait until the run ended", { skip: BROWSER_SKIP }, async () => {
	await busySession();
	await pick("queue");
	await send("Afterwards, this.");
	await shows("Queued (follow-up)");
	assert.equal(await count(BUTTON), 0);
	assert.equal(await count(CHIP), 0, "the command is not moved");
	clean();
});

it("leaves a message queued with Pi's own key alone in Interrupt mode", { skip: BROWSER_SKIP }, async () => {
	await busySession();
	await send("Afterwards, this.", ALT);
	await shows("Queued (follow-up)");
	assert.equal(await count(CHIP), 0, "the command is not moved");
});

it("says that a job failed, where it started and in its panel", { skip: BROWSER_SKIP }, async () => {
	await busySession(callAnswer("bash", { command: `${waitForGate()}; echo broken; exit 3` }));
	await send("What's up?");
	await shows("I read your message.");
	await visible(ENTRY("running"));
	openGate();
	await visible(ENTRY("failed"));
	assert.match(await page.browser.text(ENTRY("failed")), /Failed/);
	await gone(CHIP);
	await shows("I read the result.");
	await page.browser.click(ENTRY("failed"));
	await page.browser.wait(`document.querySelector('[data-interrupt-panel="failed"]') !== null`);
	await page.browser.wait(`/broken/.test(document.querySelector("[data-interrupt-panel]").textContent)`);
	await shot("failed");
	clean();
});

it("reads two messages sent right after each other, both at once", { skip: BROWSER_SKIP }, async () => {
	await busySession(undefined, ["I read the first.", "I read the second.", "Spare."]);
	await send("First.");
	await send("Second.");
	await page.browser.wait(`!document.body.textContent.includes("Queued")`);
	await visible(CHIP);
	await page.browser.wait(
		`document.body.textContent.includes("Second.") && /I read the (first|second)\\./.test(document.body.textContent)`,
	);
	assert.match(await page.browser.text(CHIP), /1 command/, "the command goes on");
	clean();
});
