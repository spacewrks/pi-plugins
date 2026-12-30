// The plugin on the server: its tools' switches, and `Recall`, which finds the sessions the calling agents may read
// (`reach.ts`), searches Pi's index in those alone (`index-file.ts`), and reads a transcript through its own session's
// worker (started if down).

import { join } from "node:path";
import { allow, constant, defineFacet, deny, forbidden, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import { RECALL_SWITCHES, RecallToolsKind } from "./contract.ts";
import { searchIndex } from "./index-file.ts";
import { nameHas } from "./match.ts";
import { Recall, SessionTranscript } from "./own.ts";
import { sessionRecallPlugin } from "./plugin.ts";
import { reachable } from "./reach.ts";

const Switches = sessionRecallPlugin.thingValue(RecallToolsKind, "switches", switchesValue(RECALL_SWITCHES));

export default defineFacet((host) => {
	serveToolSwitches(host, RecallToolsKind, RECALL_SWITCHES, Switches);
	host.serve(
		Recall,
		(_params, _principal, { session: from }, self) => {
			const runtime = self.registry(ServerRuntime);
			return {
				search: ({ query, session, limit = 10 }, ctx) =>
					runtime.value.host.root(async (root) => {
						const reach = await reachable(from, ctx, root);
						if (session !== undefined && !reach.has(session)) throw notReachable(session);
						const sessions = session === undefined ? [...reach.keys()] : [session];
						const path = join(runtime.value.dataDir, "server", "search.sqlite");
						const found = searchIndex(path, { query, sessions, limit: limit + 1 });
						return {
							hits: found.slice(0, limit).map((hit) => ({ ...hit, name: reach.get(hit.session) ?? "" })),
							named: sessions
								.map((id) => ({ session: id, name: reach.get(id) ?? "" }))
								.filter(({ name }) => nameHas(name, query))
								.slice(0, limit),
							searched: sessions.length,
							more: found.length > limit,
						};
					}, ctx),
				read: ({ session, ...args }, ctx) =>
					runtime.value.host.root(async (root) => {
						const name = (await reachable(from, ctx, root)).get(session);
						if (name === undefined) throw notReachable(session);
						const transcript = await root.get(SessionTranscript, { session });
						return { session, name, ...(await transcript.read(args, root)) };
					}, ctx),
			};
		},
		{ admit: workerOnly },
	);
});

/** One refusal whatever the cause, so it doesn't tell whether a session exists. */
function notReachable(session: string) {
	return forbidden(
		`session-recall: you can't read session ${session}: it is your own, archived, gone, or outside your agent network`,
	);
}

function workerOnly(_params: object, principal: PiRoamPrincipal) {
	return constant(
		principal.kind === "worker"
			? allow({ session: principal.session })
			: deny("session-recall: a session's agents only"),
	);
}
