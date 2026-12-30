// The whole plugin on a real Pi with its own vault, in a browser: an owner signs in from Settings, saves a master key and
// a service key, deploys a stand-in stack, protects it and unprotects it, and reads its run's cleaned log — and no secret
// is anywhere on the page or in what the page keeps. Infisical is faked (the global fetch) and so is Alchemy's CLI (a
// stand-in executable in a folder of its own); the server runs in this process. Runs only with `CHROMIUM_BIN`;
// `ALCHEMY_SHOTS` names a folder for screenshots.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type ThingId,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { type Browser, DESKTOP, type OpenedPage, openPage, owner, within } from "@earendil-works/pi-roam/v1/testing";
import { ConnectionKind, type RunResult } from "../contract.ts";
import { FakeInfisical } from "./fake-infisical.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OPTIONS = { timeout: 90_000, skip: process.env.CHROMIUM_BIN === undefined ? "no CHROMIUM_BIN" : false };
const STACK = "Landing";
const STAGE = "dev";

it("connects and saves a master key from Settings", OPTIONS, async () => {
	await withPage(
		(infisical) => infisical.keys.set("BOAT_API_KEY", "the-boat-key"),
		async (page, infisical) => {
			const { browser } = await openSettings(page);
			await shot(page, "1-unconnected");
			await connect(page, infisical);
			await browser.wait(`document.querySelector("[data-alchemy-key=BOAT_API_KEY]") !== null`);
			const form = `form:has([data-alchemy-save-key]) input`;
			await browser.type(`${form}:not([type=password])`, "cloudflare_api_token");
			await browser.type(`${form}[type=password]`, "the-cloudflare-token");
			await browser.click("[data-alchemy-save-key]");
			await browser.wait(`document.querySelector("[data-alchemy-key=CLOUDFLARE_API_TOKEN]") !== null`);
			await shot(page, "2-connected");
			assert.equal(infisical.keys.get("CLOUDFLARE_API_TOKEN"), "the-cloudflare-token");
			await assertNothingLeaked(page, [infisical.clientSecret, "the-cloudflare-token", "the-boat-key"]);
		},
	);
});

it("saves a service key for apps from Settings", OPTIONS, async () => {
	await withPage(
		() => {},
		async (page, infisical) => {
			await openSettings(page);
			await connect(page, infisical);
			await saveServiceKey(page, "openai_api_key", "the-openai-key");
			assert.equal(infisical.serviceKeys.get("OPENAI_API_KEY"), "the-openai-key");
			await shot(page, "3-service-key");
			await assertNothingLeaked(page, [infisical.clientSecret, "the-openai-key"]);
		},
	);
});

it("deploys a stand-in stack, protects it and shows its run's cleaned log", OPTIONS, async () => {
	const folder = await standInProject();
	try {
		await withPage(
			(infisical) => infisical.keys.set("BOAT_API_KEY", "the-boat-key"),
			async (page, infisical) => {
				const { browser, pi, id } = await openSettings(page);
				await connect(page, infisical);
				// The stand-in stack's service key, whose value its CLI prints: one more secret to redact.
				await saveServiceKey(page, "openai_api_key", "the-openai-key");

				const result = await deploy(page, { pi, id, folder });
				assert.equal(result.status, "succeeded", `the stand-in deploy succeeded: ${result.error}`);
				assert.equal(result.stack, STACK);

				const stack = `[data-alchemy-stack="${STACK}:${STAGE}"]`;
				await browser.wait(`document.querySelector('${stack}') !== null`);
				assert.equal(await protectedMark(page, stack), "false");
				assert.match(await browser.text(stack), /<redacted>/, "the secret output reads as redacted");
				await shot(page, "4-stack");

				const toggle = `[data-alchemy-toggle-protect="${STACK}:${STAGE}"]`;
				await browser.click(toggle);
				await browser.wait(`document.querySelector('${stack}[data-alchemy-protected="true"]') !== null`);
				assert.equal(await protectedMark(page, stack), "true");
				await browser.click(toggle);
				await browser.wait(`document.querySelector('${stack}[data-alchemy-protected="false"]') !== null`);
				assert.equal(await protectedMark(page, stack), "false");

				const run = `[data-alchemy-run="${result.runId}"]`;
				await browser.wait(`document.querySelector('${run}') !== null`);
				const row = await browser.text(run);
				assert.match(row, /deploy/, "the run says what it ran");
				assert.match(row, /\+1 create/, "the run says what it changed");
				assert.ok(row.includes(page.as.name), `the run says who ran it: ${row}`);
				assert.equal(
					await browser.evaluate<string>(`document.querySelector('${run}').dataset.alchemyRunStatus`),
					"succeeded",
				);

				const show = `[data-alchemy-run-log-toggle="${result.runId}"]`;
				await browser.click(show);
				const shown = `[data-alchemy-run-log="${result.runId}"]`;
				await browser.wait(`document.querySelector('${shown}') !== null`);
				const log = await browser.text(shown);
				assert.match(log, /using \[REDACTED\] and \[REDACTED\] in dev/, "both keys it was handed read as redacted");
				assert.match(log, /Landing\/Worker/, "the log says what it did");
				await shot(page, "5-run-log");

				await assertNothingLeaked(page, [infisical.clientSecret, "the-boat-key", "the-openai-key"]);
			},
		);
	} finally {
		await rm(folder, { recursive: true, force: true });
	}
});

/** A page of a real Pi whose Infisical is `fake` and the plugin in a folder of its own, closed after `run`. */
async function withPage(
	fake: (infisical: FakeInfisical) => void,
	run: (page: OpenedPage, infisical: FakeInfisical) => Promise<void>,
): Promise<void> {
	const infisical = new FakeInfisical();
	fake(infisical);
	const real = globalThis.fetch;
	mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) =>
		String(input).startsWith("https://us.infisical.com/") ? infisical.fetch(input, init) : real(input, init),
	);
	const plugin = await pluginCopy();
	try {
		const page = await openPage({ plugins: [plugin], as: owner, viewport: DESKTOP }, context);
		try {
			await run(page, infisical);
		} finally {
			await page.close(context);
		}
	} finally {
		mock.restoreAll();
		await rm(plugin, { recursive: true, force: true });
	}
}

/** Pi's one connection's Settings page, with what the test calls the server with. */
async function openSettings(page: OpenedPage): Promise<{ browser: Browser; pi: WorkspaceId; id: ThingId }> {
	const { host } = page.server;
	const pi = await host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	const { thing } = await host.get(OneThing, { kind: ConnectionKind.name }, context);
	const id = (await until(thing, (id) => id !== "", within("the connection", context))) as ThingId;
	await page.open(`/w/${pi}/t/${id}/settings`);
	await page.browser.wait(`document.querySelector("[data-alchemy-status]") !== null`);
	return { browser: page.browser, pi, id };
}

/** Signs in from Settings, unless this Pi's connection is signed in already. */
async function connect(page: OpenedPage, infisical: FakeInfisical): Promise<void> {
	const { browser } = page;
	await browser.wait(
		`document.querySelector("[data-alchemy-connect]") !== null || document.querySelector("[data-alchemy-status=connected]") !== null`,
	);
	if (!(await browser.evaluate<boolean>(`document.querySelector("[data-alchemy-connect]") !== null`))) return;
	const inputs = `form:has([data-alchemy-connect]) input`;
	await browser.type(`${inputs}:not([type=password]):not([value=alchemy-master-keys])`, "an-id");
	await browser.type(`${inputs}[type=password]`, infisical.clientSecret);
	await browser.click("[data-alchemy-connect]");
	await browser.wait(`document.querySelector("[data-alchemy-status=connected]") !== null`);
}

/** Saves a service key for apps from Settings and waits for its name to show. */
async function saveServiceKey(page: OpenedPage, name: string, value: string): Promise<void> {
	const { browser } = page;
	const form = `form:has([data-alchemy-save-service-key]) input`;
	await browser.type(`${form}:not([type=password])`, name);
	await browser.type(`${form}[type=password]`, value);
	await browser.click("[data-alchemy-save-service-key]");
	await browser.wait(`document.querySelector("[data-alchemy-service-key=${name.trim().toUpperCase()}]") !== null`);
}

/** Runs `deploy` in `folder` as the page's person: through the server, as a person's or an agent's call does. */
function deploy(
	page: OpenedPage,
	target: { readonly pi: WorkspaceId; readonly id: ThingId; readonly folder: string },
): Promise<RunResult> {
	return page.server.host.root(
		async (ctx) => {
			const ref = await ctx.get(ConnectionKind.contract, { workspace: target.pi, thing: target.id });
			const run = withTicks(ref, "run");
			if (run === undefined) throw new Error("this person may not run stacks");
			return run.deploy({ folder: target.folder, stage: STAGE }, ctx);
		},
		context,
		{ principal: page.as },
	);
}

/** The `data-alchemy-protected` mark of the stack `selector` matches. */
function protectedMark(page: OpenedPage, selector: string): Promise<string> {
	return page.browser.evaluate<string>(`document.querySelector(${JSON.stringify(selector)}).dataset.alchemyProtected`);
}

/** Asserts none of `secrets` is anywhere the page shows or keeps: its DOM, its storage, its inputs' values. */
async function assertNothingLeaked(page: OpenedPage, secrets: readonly string[]): Promise<void> {
	const kept = await page.browser.evaluate<string>(
		`document.documentElement.outerHTML + JSON.stringify(localStorage) + [...document.querySelectorAll("input")].map((input) => input.value).join()`,
	);
	for (const secret of secrets) assert.ok(!kept.includes(secret), `${secret} is nowhere on the page`);
}

/** The plugin's own files in a folder of their own: the repository's `node_modules` holds a whole Pi Roam. */
async function pluginCopy(): Promise<string> {
	const copy = await mkdtemp(join(tmpdir(), "alchemy-plugin-"));
	for (const name of await readdir(ROOT))
		if (/\.(ts|tsx|json)$/.test(name) && name !== "package-lock.json") await cp(join(ROOT, name), join(copy, name));
	return copy;
}

/** A project folder whose `alchemy` is a stand-in: it logs the keys it was handed and answers with its stack's outputs. */
async function standInProject(): Promise<string> {
	const folder = await mkdtemp(join(tmpdir(), "alchemy-project-"));
	await writeFile(join(folder, "alchemy.run.ts"), `export default Alchemy.Stack("${STACK}", {});\n`);
	await mkdir(join(folder, "node_modules", ".bin"), { recursive: true });
	await writeFile(join(folder, "node_modules", ".bin", "alchemy"), STAND_IN_ALCHEMY, { mode: 0o755 });
	return folder;
}

/** Alchemy's CLI, stood in for: it prints the keys it was handed, which the runner must redact before the page sees it. */
const STAND_IN_ALCHEMY = `#!/usr/bin/env node
const args = process.argv.slice(2);
const at = args.indexOf("--stage");
const stage = at === -1 ? "dev" : args[at + 1];
const say = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
if (args[0] === "state") {
	process.stdout.write(
		JSON.stringify({ url: "https://landing.example.com", apiKey: { __redacted__: process.env.BOAT_API_KEY ?? "" } }),
	);
	process.exit(0);
}
const action = args[0] === "destroy" ? "delete" : "create";
say({ kind: "event", data: { type: "stack.info", stack: "${STACK}", stage } });
say({
	kind: "log",
	level: "info",
	data: {
		message:
			"using " + (process.env.BOAT_API_KEY ?? "no master key") +
			" and " + (process.env.OPENAI_API_KEY ?? "no service key") + " in " + stage,
	},
});
say({
	kind: "event",
	data: {
		type: "plan.resource.completed",
		fqn: "${STACK}/Worker",
		logicalId: "Worker",
		resourceType: "Cloudflare.Worker",
		action,
	},
});
say({
	kind: "event",
	data: { type: "apply.resource.status", fqn: "${STACK}/Worker", status: "success", resourceType: "Cloudflare.Worker" },
});
`;

/** A screenshot named `name`, where one was asked for. */
async function shot({ browser }: OpenedPage, name: string): Promise<void> {
	const folder = process.env.ALCHEMY_SHOTS;
	if (folder !== undefined) await browser.screenshot(join(folder, `${name}.png`));
}
