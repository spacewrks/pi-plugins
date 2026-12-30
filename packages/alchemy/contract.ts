// The connection (`spacewrks.alchemy.connection`): the one Infisical project the master keys live in, one per Pi. Read (people
// and agents) sees whether it works and which keys are there, by name only; Edit (people) signs in, checks again and
// writes a key. No member ever answers a key or the sign-in. Data only: every facet imports it.
import { admin, arr, bool, method, obj, oneOf, str, viewer } from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { alchemyPlugin } from "./plugin.ts";

/** Where the connection stands: no sign-in saved yet, its last check worked, or it failed (`problem` says why). */
export const Status = oneOf("unconnected", "connected", "failed");

/** The project's slug the form starts with. */
export const DEFAULT_PROJECT = "alchemy-master-keys";

/** A master key's name: the environment variable Alchemy's providers read. */
const KeyName = str({ min: 1, max: 100, pattern: "^[A-Z][A-Z0-9_]*$" });

/** The connection to the Infisical project holding the master keys. */
export const ConnectionKind = alchemyPlugin.thing("connection", {
	version: 1,
	state: {
		status: Status,
		/** The Infisical project's slug; `""` while unconnected. */
		project: str(),
		/** The names of the master keys there at the last check, sorted. */
		keys: arr(str()),
		/** What the last check failed with; `""` when it worked. */
		problem: str(),
	},
	methods: {
		/** Signs in with a machine identity and keeps the sign-in, once it could read the project. */
		connect: method(
			obj({
				project: str({ min: 1, max: 200, pattern: "^[a-z0-9][a-z0-9-]*$" }),
				clientId: str({ min: 1, max: 200 }),
				clientSecret: str({ min: 1, max: 1_000 }),
			}),
		),
		/** Reads the project again; answers whether that worked. */
		check: method(obj({}), bool()),
		/** Adds or replaces one master key in the project. */
		setKey: method(obj({ name: KeyName, value: str({ min: 1, max: 20_000 }) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["status", "project", "keys", "problem"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			for: "people",
			gives: ["read", "connect", "check", "setKey"],
			atLeast: admin,
		},
	},
	seed: { name: "Alchemy", input: {} },
});
