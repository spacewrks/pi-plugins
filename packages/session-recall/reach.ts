// Which other sessions a session's agents may read, asked anew at every call. Two of Pi's own boundaries, no new one:
//
// 1. The agent network: the sessions Pi's agent to agent broker says they may start with. The broker is asked as the
//    calling agents (the call's own `ctx`), so its rules (network, inbox, Private, archived) are Pi's, not a copy.
// 2. A role: the sessions where they have Read on the agent, a Private one they were given a role in too.
//
// A session they may only reply to is in neither.

import {
	type Ctx,
	callerKeyOf,
	idOf,
	isChordError,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	RolePlaces,
	type SessionId,
	sessionOf,
	ThingsList,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { MessagesKind } from "@earendil-works/pi-roam/v1/agent-to-agent";
import { SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";

/** The other sessions `from`'s agents may read now, by id, with their names. `ctx`: their call; `root`: the server's. */
export async function reachable(
	from: SessionId,
	ctx: Ctx<PiRoamPrincipal>,
	root: Ctx<PiRoamPrincipal>,
): Promise<Map<SessionId, string>> {
	const [network, role] = await Promise.all([byNetwork(from, ctx, root), byRole(from, ctx, root)]);
	const all = new Map([...network, ...role]);
	all.delete(from);
	return all;
}

async function byNetwork(
	from: SessionId,
	ctx: Ctx<PiRoamPrincipal>,
	root: Ctx<PiRoamPrincipal>,
): Promise<Map<SessionId, string>> {
	const found = new Map<SessionId, string>();
	const things = await root.get(ThingsList, { workspace: from, kind: MessagesKind.name, from: "" });
	let rows: (typeof things.list.value)["rows"];
	try {
		const listed = await things.list.watch(root);
		rows = listed.value.rows;
		await listed.stop();
	} finally {
		things.release();
	}
	// Nearest last, as the broker finds the one in effect.
	const nearest = rows.findLast((row) => !row.hidden);
	const thing = nearest === undefined ? undefined : idOf(MessagesKind, nearest);
	if (thing === undefined) return found;
	try {
		const held = await ctx.get(MessagesKind.contract, { workspace: from, thing });
		try {
			const broker = withTicks(held, "use");
			if (broker === undefined) return found;
			let cursor: string | undefined;
			do {
				const page = await broker.list(cursor === undefined ? {} : { cursor }, ctx);
				for (const row of page.sessions) if (row.may === "start") found.set(row.session, row.name);
				cursor = page.next;
			} while (cursor !== undefined);
			return found;
		} finally {
			held.release();
		}
	} catch (error) {
		// Its `list` is switched off here, or it went away: no network to read through.
		if (isChordError(error, "forbidden")) return new Map();
		throw error;
	}
}

async function byRole(
	from: SessionId,
	ctx: Ctx<PiRoamPrincipal>,
	root: Ctx<PiRoamPrincipal>,
): Promise<Map<SessionId, string>> {
	const places = await ctx.get(RolePlaces, {
		under: PI_WORKSPACE,
		kind: SessionWorkspace.name,
		containers: false,
		makes: "",
		activity: false,
	});
	const found = new Map<SessionId, string>();
	try {
		const listed = await places.list.watch(ctx);
		const rows = listed.value.rows;
		await listed.stop();
		for (const { workspace, name } of rows) {
			const session = sessionOf(workspace);
			if (session !== from && (await mayRead(from, session, root))) found.set(session, name);
		}
		return found;
	} finally {
		places.release();
	}
}

/** Whether `from`'s agents have Read on session `session`'s agent: what lets a person see its transcripts. */
async function mayRead(from: SessionId, session: SessionId, root: Ctx<PiRoamPrincipal>): Promise<boolean> {
	const access = await root.get(SessionAccess, { session, callerKey: callerKeyOf({ kind: "agent", session: from }) });
	try {
		return access.state.value.kind === "live" && access.answer.value?.ticks.includes("read") === true;
	} finally {
		access.release();
	}
}
