// A message from a subagent reads as one line until it is asked for ("Message from reviewer", with the agent's mark).
// The native sender line (which opens the agent's conversation), the body, Pi's Show more and its copy controls all
// stay exactly where they were: the disclosure only folds them, with a rule of this plugin's sheet, while it says it is
// collapsed. Unfolding is the same one press, and removing the disclosure puts the page back as Pi drew it.

import { MARK } from "./agent-marks.ts";

/** The attribute of the disclosure, and of the folded message. */
export const MESSAGE = "data-sw-message";

/** Whether a disclosure whose `aria-expanded` is `expanded` is open after a press: it closes, and opens again. */
export function nextExpanded(expanded: string | null): boolean {
	return expanded !== "true";
}

/**
 * Puts a disclosure at the top of the subagent message `article`, named by `label` (its words for the agent's name,
 * from the page's language) and carrying the agent's mark from its `sender` line. Answers whether it added one: a
 * message that already has its disclosure, or a sender outside such a message, gets nothing.
 */
export function summarizeMessage(
	article: HTMLElement,
	sender: HTMLElement,
	label: (name: string) => string,
	anonymous: string,
): boolean {
	if (article.querySelector(`:scope > [${MESSAGE}]`) !== null) return false;
	const name = sender.textContent?.trim() || anonymous;
	const button = document.createElement("button");
	button.type = "button";
	button.setAttribute(MESSAGE, "");
	button.setAttribute("aria-expanded", "false");
	const mark = document.createElement("span");
	mark.setAttribute("aria-hidden", "true");
	mark.style.setProperty(MARK, sender.style.getPropertyValue(MARK));
	button.append(label(name), " ", mark);
	button.addEventListener("click", () => {
		button.setAttribute("aria-expanded", String(nextExpanded(button.getAttribute("aria-expanded"))));
	});
	article.prepend(button);
	return true;
}
