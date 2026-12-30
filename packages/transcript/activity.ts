// What a transcript's rows say about who worked and how much: a mark for every agent the page names, and a
// subagent's message folded to one line until it is asked for. Nothing here reads the words of a run (that is
// `runs.ts`, which only folds Pi's own activity lines), so no tool's or plugin's wording is ever matched:
// spacewrks.interrupt's job lines and every other plugin's entries are left alone.

import { clearMark, IDENTITIES, paintMark } from "./agent-marks.ts";
import { MESSAGE, summarizeMessage } from "./agent-message.ts";

/** The elements that name an agent, and the sender lines of subagents. */
const SENDERS = '[data-transcript-sender="subagent"]';

/** The subagent messages that carry a disclosure. */
const ARTICLES = '[data-transcript-user="subagent"]';

/** What this watcher says in the page's language. */
export type ActivityTexts = {
	/** The disclosure's words for an agent ("Message from reviewer"). */
	readonly messageFrom: (name: string) => string;
	/** What an unnamed agent is called ("agent"). */
	readonly agent: string;
};

/** Paints `node`'s mark where it names an agent, and folds a subagent's message whose sender came in `root`. */
function decorate(root: HTMLElement, texts: ActivityTexts): void {
	const sender = root.matches(SENDERS) ? root : root.querySelector<HTMLElement>(SENDERS);
	const article = sender?.closest<HTMLElement>(ARTICLES);
	if (sender !== undefined && sender !== null && article !== null && article !== undefined) {
		summarizeMessage(article, sender, texts.messageFrom, texts.agent);
	}
}

/**
 * Paints the marks of every agent the page names, now and as they come, and folds each subagent's message once. Answers
 * the stop: every mark goes, every disclosure goes, and the messages are Pi's again.
 */
export function watchActivity(texts: ActivityTexts): () => void {
	const marked = new Set<HTMLElement>();
	const paint = (node: HTMLElement) => {
		const mark = paintMark(node);
		if (mark === undefined) return;
		marked.add(node);
	};
	const scan = (root: HTMLElement) => {
		if (root.matches(IDENTITIES)) paint(root);
		for (const node of root.querySelectorAll<HTMLElement>(IDENTITIES)) paint(node);
		decorate(root, texts);
	};
	const observer = new MutationObserver((records) => {
		for (const record of records) {
			if (record.type === "attributes") {
				if (!(record.target instanceof HTMLElement)) continue;
				const target = record.target;
				if (target.matches(IDENTITIES)) paint(target);
				continue;
			}
			for (const node of record.addedNodes) {
				if (node instanceof HTMLElement) scan(node);
			}
		}
	});
	observer.observe(document.body, {
		subtree: true,
		childList: true,
		attributeFilter: ["data-subagent-card", "data-subagents-row", "data-pane-tab", "data-coding-chip"],
	});
	for (const node of document.querySelectorAll<HTMLElement>(IDENTITIES)) paint(node);
	for (const sender of document.querySelectorAll<HTMLElement>(SENDERS)) decorate(sender, texts);
	return () => {
		observer.disconnect();
		for (const node of marked) clearMark(node);
		marked.clear();
		for (const button of document.querySelectorAll(`[${MESSAGE}]`)) button.remove();
	};
}
