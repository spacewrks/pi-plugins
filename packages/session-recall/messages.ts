// The plugin's texts people read: its tools kind's title and rows in Settings.

import { sessionRecallPlugin } from "./plugin.ts";

/** The plugin's texts, by key. */
export const messages = sessionRecallPlugin.messages({
	en: {
		kindTitle: "Session recall",
		toolsNote:
			"Agents here can search and read whole transcripts of the other sessions in their agent network, and of " +
			"sessions they have a role in. People who can message an agent here can ask it what those sessions say.",
		toolsHidden: "Disabled here: agents here and below can't search or read other sessions.",
		toolSearch: "Search other sessions",
		toolRead: "Read other sessions' transcripts",
	},
});
