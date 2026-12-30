// Pi's scroll-to-end button, where a reader who scrolled up can go back down, sits in the transcript's own row above the
// composer. Maui puts it at the right end of the actions bar above the composer instead, where it is out of the text and
// level with the subagents' summary. The bars there, in the order tried:
//
//   1. the subagents' summary ("[data-subagents-bar]"), Pi's own;
//   2. what runs in the background ("[data-interrupt-bar]"), from the spacewrks.interrupt plugin: its chip stands at the
//      start of the same row, so the copy stands after it rather than over it;
//
// and with neither, Pi's own button stays where it is, at the trailing edge of the composer above the dock's fade
// (details.module.css) - nothing is moved and nothing is doubled.
//
// The button is not moved but copied: Pi's stays in its React tree, where sending and scroll anchoring consult it, and
// its own press owns the focus, the smooth scroll and follow mode. The copy's press is the original's press. The copy
// follows the original as it comes and goes: it is there exactly while the original is shown.

/** The bars a copy can sit at the end of, in the order they are tried. */
export const BARS = ["[data-subagents-bar]", "[data-interrupt-bar]"] as const;

/** One of the bars named above, as a selector. */
export type Bar = (typeof BARS)[number];

/** Which of "present" (the bars on the page) a copy goes to: the first of BARS there, else null for none. */
export function sinkOf(present: readonly string[]): Bar | null {
	for (const bar of BARS) if (present.includes(bar)) return bar;
	return null;
}

/** What a copy stands on, as the watcher reads it. */
export type MirrorAt = {
	/** Pi's button is on the page still. */
	readonly slotOnPage: boolean;
	/** Pi says to show it (a reader scrolled up). */
	readonly showing: boolean;
	/** The copy is on the page still. */
	readonly mirrorOnPage: boolean;
	/** The copy is in the dock its button is in: not in one that went, or another session's. */
	readonly sameDock: boolean;
};

/** Whether the copy made for a button is still the right one where it is; else it goes and one is made again. */
export function keepMirror(at: MirrorAt): boolean {
	return at.slotOnPage && at.showing && at.mirrorOnPage && at.sameDock;
}

/** The dock a part of the transcript is in: the session's own frame of it, or the page. */
const DOCK = "[data-attach-drop]";

/** The bar a dock has, by BARS: the first there, else undefined. */
export function barIn(dock: ParentNode): Bar | undefined {
	return sinkOf(BARS.filter((bar) => dock.querySelector(bar) !== null)) ?? undefined;
}

/** Keeps a copy of Pi's scroll-to-end button at the end of the actions bar above the composer, while it is shown; the
 *  answer takes every copy back. */
export function watchDockEnd(): () => void {
	const source = "[data-transcript-to-end]";
	const shown = `${source}[data-shown]`;
	const mounted = new Map<Element, HTMLButtonElement>();

	const sync = () => {
		for (const [slot, mirror] of mounted) {
			const kept = keepMirror({
				slotOnPage: slot.isConnected,
				showing: slot.hasAttribute("data-shown"),
				mirrorOnPage: mirror.isConnected,
				sameDock: slot.closest(DOCK) === mirror.closest(DOCK),
			});
			if (kept) continue;
			mirror.remove();
			mounted.delete(slot);
		}
		for (const slot of document.querySelectorAll(shown)) {
			if (mounted.has(slot)) continue;
			const dock = slot.closest(DOCK);
			const bar = dock === null ? undefined : barIn(dock);
			const original = slot.querySelector("button");
			if (bar === undefined || !(original instanceof HTMLButtonElement)) continue;
			const mirror = original.cloneNode(true) as HTMLButtonElement;
			mirror.removeAttribute("id");
			mirror.dataset.shellToEnd = "";
			// The press moves no focus and scrolls as the original does: it is a press on the original.
			mirror.onpointerdown = (event) => event.preventDefault();
			mirror.onclick = () => original.click();
			dock?.querySelector(bar)?.append(mirror);
			mounted.set(slot, mirror);
		}
	};

	const relevant = [source, ...BARS].join(",");
	const observer = new MutationObserver((records) => {
		for (const record of records) {
			if (record.type === "attributes") {
				if (!(record.target instanceof Element) || !record.target.matches(source)) continue;
			} else {
				const touched = [...record.addedNodes, ...record.removedNodes];
				if (
					!touched.some(
						(node) =>
							node instanceof Element && (node.matches(relevant) || node.querySelector(relevant) !== null),
					)
				)
					continue;
			}
			sync();
			return;
		}
	});
	observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["data-shown"] });
	sync();
	return () => {
		observer.disconnect();
		for (const mirror of mounted.values()) mirror.remove();
		mounted.clear();
	};
}
