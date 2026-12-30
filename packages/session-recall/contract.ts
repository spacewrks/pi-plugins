// The session recall kind (`spacewrks.session-recall.tools`): whether agents get `search` and `read`, one switch each.
// Seeded at Global with both on, as Pi's own agent tools are: every session has them unless a place disables them.

import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { sessionRecallPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/** The switches, in the order Settings shows them. */
export const RECALL_SWITCHES = ["search", "read"] as const;

/** The session recall tools: Use gives the agents those switched on. */
export const RecallToolsKind = sessionRecallPlugin.thing("tools", toolSwitches(RECALL_SWITCHES, "Session recall"));
