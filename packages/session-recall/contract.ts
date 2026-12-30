// The session recall kind (`spacewrks.session-recall.tools`): whether agents get `search` and `read`, one switch each.
// Not seeded: whole transcripts are a person's to open, so no agent has the tools until a person adds one at a place. A
// Pi that ran 0.1.0 keeps the one it seeded at Global.

import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { sessionRecallPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

/** The switches, in the order Settings shows them. */
export const RECALL_SWITCHES = ["search", "read"] as const;

const { seed: _notSeeded, ...declaration } = toolSwitches(RECALL_SWITCHES, "Session recall");

/** The session recall tools: Use gives the agents those switched on. */
export const RecallToolsKind = sessionRecallPlugin.thing("tools", declaration);
