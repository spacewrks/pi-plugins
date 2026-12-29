// The whole plugin on a real Pi with its own vault, in a browser: an owner signs in from Settings and saves a key, and
// neither secret is on the page or in what the page keeps. Infisical is faked (the global fetch; the server runs in this
// process). Runs only with `CHROMIUM_BIN`; `ALCHEMY_SHOTS` names a folder for screenshots.
import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { DESKTOP, openPage, owner, within } from "@earendil-works/pi-roam/v1/testing";
import { ConnectionKind } from "../contract.ts";
import { FakeInfisical } from "./fake-infisical.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const OPTIONS = { timeout: 90_000, skip: process.env.CHROMIUM_BIN === undefined ? "no CHROMIUM_BIN" : false };

it("connects and saves a key from Settings", OPTIONS, async () => {
	const infisical = new FakeInfisical();
	infisical.keys.set("BOAT_API_KEY", "the-boat-key");
	const real = globalThis.fetch;
	mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) =>
		String(input).startsWith("https://us.infisical.com/") ? infisical.fetch(input, init) : real(input, init),
	);
	const plugin = await pluginCopy();
	const page = await openPage({ plugins: [plugin], as: owner, viewport: DESKTOP }, context);
	try {
		const { host } = page.server;
		const pi = await host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
		const { thing } = await host.get(OneThing, { kind: ConnectionKind.name }, context);
		const id = await until(thing, (id) => id !== "", within("the connection", context));
		const { browser } = page;
		await page.open(`/w/${pi}/t/${id}/settings`);
		await browser.wait(`document.querySelector("[data-alchemy-connect]") !== null`);
		await shot(page, "1-unconnected");
		const inputs = `form:has([data-alchemy-connect]) input`;
		await browser.type(`${inputs}:not([type=password]):not([value=alchemy-master-keys])`, "an-id");
		await browser.type(`${inputs}[type=password]`, infisical.clientSecret);
		await browser.click("[data-alchemy-connect]");
		await browser.wait(`document.querySelector("[data-alchemy-key=BOAT_API_KEY]") !== null`);
		const form = `form:has([data-alchemy-save-key]) input`;
		await browser.type(`${form}:not([type=password])`, "cloudflare_api_token");
		await browser.type(`${form}[type=password]`, "the-cloudflare-token");
		await browser.click("[data-alchemy-save-key]");
		await browser.wait(`document.querySelector("[data-alchemy-key=CLOUDFLARE_API_TOKEN]") !== null`);
		await shot(page, "2-connected");
		assert.equal(infisical.keys.get("CLOUDFLARE_API_TOKEN"), "the-cloudflare-token");
		const kept = await browser.evaluate<string>(
			`document.documentElement.outerHTML + JSON.stringify(localStorage) + [...document.querySelectorAll("input")].map((i) => i.value).join()`,
		);
		for (const secret of [infisical.clientSecret, "the-cloudflare-token", "the-boat-key"])
			assert.ok(!kept.includes(secret), `${secret} is gone from the page`);
	} finally {
		await page.close(context);
		mock.restoreAll();
		await rm(plugin, { recursive: true, force: true });
	}
});

/** The plugin's own files in a folder of their own: the repository's `node_modules` holds a whole Pi Roam. */
async function pluginCopy(): Promise<string> {
	const copy = await mkdtemp(join(tmpdir(), "alchemy-plugin-"));
	for (const name of await readdir(ROOT))
		if (/\.(ts|tsx|json)$/.test(name) && name !== "package-lock.json") await cp(join(ROOT, name), join(copy, name));
	return copy;
}

/** A screenshot named `name`, where one was asked for. */
async function shot({ browser }: Awaited<ReturnType<typeof openPage>>, name: string): Promise<void> {
	const folder = process.env.ALCHEMY_SHOTS;
	if (folder !== undefined) await browser.screenshot(join(folder, `${name}.png`));
}
