// The connection on the server: its sign-in in Pi's vault (Secrets), what the last check found, and its methods. The
// things layer admits callers; nothing here checks one.
import { arr, type Ctx, defineFacet, invalid, obj, type PiRoamPrincipal, str } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { Secrets, withSecret } from "@earendil-works/pi-roam/v1/server/secrets";
import { ConnectionKind, Status } from "./contract.ts";
import { type Identity, InfisicalError, openProject } from "./infisical.ts";
import { messages } from "./messages.ts";
import { alchemyPlugin } from "./plugin.ts";

/** What is kept of the connection: `token` names the sign-in in Secrets (`""`: none), never the sign-in itself. */
const Kept = alchemyPlugin.thingValue(ConnectionKind, "sign-in", {
	version: 1,
	schema: obj({ status: Status, project: str(), token: str(), keys: arr(str()), problem: str() }),
	empty: { status: "unconnected", project: "", token: "", keys: [], problem: "" },
});

export default defineFacet((host) => {
	thingServer(host, ConnectionKind, {
		values: [Kept],
		implement: ({ thing, self }) => {
			const kept = Kept.at(self, thing);
			const secrets = self.get(Secrets, {});

			/** The project, signed in to with the kept sign-in. */
			const open = async (ctx: Ctx<PiRoamPrincipal>) => {
				const { token, project } = kept.value.value;
				if (token === "")
					throw invalid("args", "alchemy: not connected", { message: messages.message("notConnected") });
				// Written by `connect`: an identity's JSON.
				const identity = await withSecret(
					secrets,
					{ thing, token },
					(bytes) => JSON.parse(new TextDecoder().decode(bytes)) as Identity,
					ctx,
				);
				return openProject(identity, project);
			};

			return {
				status: () => self.derive([kept.value], ([value]) => value.status),
				project: () => self.derive([kept.value], ([value]) => value.project),
				keys: () => self.derive([kept.value], ([value]) => value.keys),
				problem: () => self.derive([kept.value], ([value]) => value.problem),
				connect: async ({ project, clientId, clientSecret }, ctx) => {
					const identity: Identity = { clientId: clientId.trim(), clientSecret: clientSecret.trim() };
					const keys = await told(async () => names(await (await openProject(identity, project)).read()));
					const value = new TextEncoder().encode(JSON.stringify(identity));
					const token = await secrets.put({ thing, value }, ctx).finally(() => value.fill(0));
					await kept.update(() => ({ status: "connected", project, token, keys, problem: "" }), ctx);
					// The sign-in it replaced, and any a stopped connect left.
					await secrets.keepOnly({ thing, tokens: [token] }, ctx);
					return null;
				},
				check: async (_args, ctx) => {
					const { token } = kept.value.value;
					try {
						const keys = names(await (await open(ctx)).read());
						await kept.update(
							// Replaced meanwhile: the newer sign-in's word stands.
							(now) => (now.token === token ? { ...now, status: "connected", keys, problem: "" } : now),
							ctx,
						);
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
					await told(async () => (await open(ctx)).write(name, value.trim()));
					await kept.update((now) => ({ ...now, keys: [...new Set([...now.keys, name])].sort() }), ctx);
					return null;
				},
			};
		},
	});
});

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
