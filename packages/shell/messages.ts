// The shell's own words, as the parts that draw them read them.

import { shellPlugin } from "./plugin.ts";

export const messages = shellPlugin.messages({
	en: {
		resetOrder: "Reset order",
		apps: "Apps",
		views: "Views",
		pin: (name: string) => `Pin ${name} to the top bar`,
		pinShort: "Pin to the top bar",
		unpin: (name: string) => `Unpin ${name}`,
		unpinShort: "Unpin",
		pinHint: "Pin one to keep its button in the top bar.",
		markUnread: "Mark as unread",
		markRead: "Mark as read",
		expandSidebar: "Expand sidebar",
		collapseSidebar: "Collapse sidebar",
		showPanel: "Show the right panel",
		hidePanel: "Hide the right panel",
		yourSettings: (name: string) => `${name}, your settings`,
	},
});
