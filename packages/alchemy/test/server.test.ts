// The connection on the server against a fake Infisical (the global fetch replaced): signing in keeps the names of the
// keys and nothing secret, a refusal keeps nothing, a key is written, a failed check says why, and who may do what.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it, mock } from "node:test";
import { fileURLToPath } from "node:url";
import type { IdOf } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, defineFacet, until } from "@earendil-works/pi-roam/v1";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { type KindServer, kindServer, within } from "@earendil-works/pi-roam/v1/testing";
import { ConnectionKind } from "../contract.ts";
import { alchemyPlugin } from "../plugin.ts";
import alchemyServer from "../server.ts";
import { FakeInfisical } from "./fake-infisical.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SIGN_IN = { project: "alchemy-master-keys", clientId: "id", clientSecret: "the-client-secret" };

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

let k: KindServer<typeof ConnectionKind>;
let connection: IdOf<typeof ConnectionKind>;
let infisical: FakeInfisical;

beforeEach(async () => {
	vault.clear();
	infisical = new FakeInfisical();
	infisical.keys.set("BOAT_API_KEY", "the-boat-key");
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
});

it("signs in and shows the keys' names alone", async () => {
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await ref.connect!(SIGN_IN, ctx);
		await until(ref.status!, (status) => status === "connected", within("connected", ctx));
		assert.deepEqual(ref.keys!.value, ["BOAT_API_KEY"]);
	});
});

it("keeps nothing of a refused sign-in", async () => {
	const ann = await admin();
	infisical.clientSecret = "another";
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await assert.rejects(ref.connect!(SIGN_IN, ctx), (error: Error) => !error.message.includes(SIGN_IN.clientSecret));
		assert.equal(ref.status!.value, "unconnected");
		assert.equal(vault.size, 0);
	});
});

it("adds a key and replaces one", async () => {
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await ref.connect!(SIGN_IN, ctx);
		await ref.setKey!({ name: "CLOUDFLARE_API_TOKEN", value: "cf" }, ctx);
		await ref.setKey!({ name: "BOAT_API_KEY", value: "newer" }, ctx);
		await ref.connect!(SIGN_IN, ctx);
		assert.equal(vault.size, 1, "the sign-in it replaced is gone");
		await until(ref.keys!, (keys) => keys.length === 2, within("both keys", ctx));
	});
	assert.deepEqual(Object.fromEntries(infisical.keys), { BOAT_API_KEY: "newer", CLOUDFLARE_API_TOKEN: "cf" });
});

it("says why a check failed, and recovers", async () => {
	const ann = await admin();
	await k.holding(ann, k.pi, connection, async (ref, ctx) => {
		await ref.connect!(SIGN_IN, ctx);
		infisical.clientSecret = "rotated";
		assert.equal(await ref.check!({}, ctx), false);
		await until(ref.problem!, (problem) => problem === "badSignIn", within("the problem", ctx));
		infisical.clientSecret = SIGN_IN.clientSecret;
		assert.equal(await ref.check!({}, ctx), true);
		await until(ref.status!, (status) => status === "connected", within("connected again", ctx));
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

/** Ann, an Admin of Pi. */
async function admin() {
	const ann = await k.person("Ann");
	await k.role(k.pi, k.pi, { kind: "person", person: ann.person }, "admin");
	return ann;
}
