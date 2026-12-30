// What a working agent is thinking, while it thinks it: the newest block of the run's thinking, its heading and its
// words, written into the line Pi already gives the thought (`[data-transcript-thought]`, a run's supporting text).
//
// Pi's own detail is hidden by this plugin's sheet while this is drawn, and only this: the element, its place and its
// box stay Pi's, so nothing below moves when a run ends. A reader who scrolls up is left where they are; one at the end
// follows the newest words.

import type { FacetSelf, SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import { pageHold, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { latestBlock, sourceThinking, type ThoughtSource } from "./thought.ts";

/** The line a run gives its thought. */
const THOUGHT = "[data-transcript-thought]";

/** The member a held conversation's thinking comes from: its view, one object per revision. */
const VIEW = ["view"] as const;

/** A run's thought line, and the conversation whose thinking it shows. */
type Target = {
	readonly key: number;
	readonly target: HTMLElement;
	readonly session: SessionId;
	readonly conversation: ConversationKey;
};

/** The plugin on the page: the live thought of every run it draws. */
export function thoughtPreview(self: FacetSelf): void {
	pageHold(self, ThoughtPreview);
}

/** Finds the thought lines as they come and go, and draws one preview per line. */
function ThoughtPreview() {
	const [items, setItems] = useState<readonly Target[]>([]);
	useEffect(() => {
		let sequence = 0;
		const tracked = new Map<HTMLElement, Target>();
		const add = (target: HTMLElement) => {
			if (tracked.has(target)) return;
			const frame = target.closest<HTMLElement>("[data-coding-session],[data-transcript-session]");
			const session = frame?.dataset.codingSession ?? frame?.dataset.transcriptSession;
			const conversation = target.closest<HTMLElement>("[data-transcript]")?.dataset.transcript;
			if (session === undefined || conversation === undefined || !/^[1-9]\d{0,19}$/.test(conversation)) return;
			tracked.set(target, {
				key: ++sequence,
				target,
				session: session as SessionId,
				conversation: conversation as ConversationKey,
			});
			setItems([...tracked.values()]);
		};
		const scan = (root: Element) => {
			if (root.matches(THOUGHT)) add(root as HTMLElement);
			if (root.childElementCount > 0) for (const node of root.querySelectorAll(THOUGHT)) add(node as HTMLElement);
		};
		const observer = new MutationObserver((records) => {
			let removed = false;
			for (const record of records) {
				for (const node of record.addedNodes) if (node instanceof Element) scan(node);
				if (!removed && tracked.size > 0 && record.removedNodes.length > 0) removed = true;
			}
			if (!removed) return;
			let changed = false;
			for (const [element] of tracked) {
				if (element.isConnected) continue;
				delete element.dataset.swThought;
				tracked.delete(element);
				changed = true;
			}
			if (changed) setItems([...tracked.values()]);
		});
		scan(document.body);
		observer.observe(document.body, { subtree: true, childList: true });
		return () => {
			observer.disconnect();
			for (const element of tracked.keys()) delete element.dataset.swThought;
			tracked.clear();
		};
	}, []);
	return items.map((item) => <Slot key={item.key} item={item} />);
}

/**
 * One run's thought: the newest block of the conversation's thinking, in the run's own thought line. The line is the
 * scroller (this plugin's sheet makes it one), so a reader's scroll is read where they made it.
 */
function Slot({ item }: { readonly item: Target }) {
	const { session, conversation, target } = item;
	const hold = useHeld(AgentConversation, { session, conversation }, VIEW);
	const view = hold.kind === "ready" ? (hold.held.data.view as ThoughtSource | undefined) : undefined;
	const block = useMemo(() => latestBlock(sourceThinking(view)), [view]);
	const pinned = useRef(true);
	const shown = useRef<string | undefined>(undefined);

	// Whether the reader is at the end: the only state that decides who scrolls.
	useEffect(() => {
		const onScroll = () => {
			pinned.current = target.scrollHeight - target.clientHeight - target.scrollTop <= 4;
		};
		target.addEventListener("scroll", onScroll, { passive: true });
		return () => target.removeEventListener("scroll", onScroll);
	}, [target]);

	// The line carries the attribute only while there is a preview to stand in for Pi's own detail.
	const shownBlock = block !== undefined;
	useLayoutEffect(() => {
		if (!shownBlock) {
			delete target.dataset.swThought;
			return;
		}
		target.dataset.swThought = "";
		return () => {
			delete target.dataset.swThought;
		};
	}, [target, shownBlock]);

	useLayoutEffect(() => {
		if (block === undefined) return;
		// A new block starts at its first word; the one being written is followed while the reader stays at its end.
		if (shown.current !== block.key) {
			shown.current = block.key;
			pinned.current = true;
			target.scrollTop = 0;
			return;
		}
		if (pinned.current) target.scrollTop = target.scrollHeight;
	}, [target, block]);

	if (block === undefined || !target.isConnected) return null;
	return createPortal(
		<div data-sw-thought-stack="">
			<div key={block.key} data-sw-thought-body="">
				{block.heading === undefined ? null : <div data-sw-thought-heading="">{block.heading}</div>}
				{block.body === "" ? null : <div data-sw-thought-text="">{block.body}</div>}
			</div>
		</div>,
		target,
	);
}
