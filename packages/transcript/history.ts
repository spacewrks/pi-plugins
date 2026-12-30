// A fast fling can hit the top between Pi's list scheduling an earlier page and committing it: Chromium then skips
// scroll anchoring, and the list's own one-pixel nudge comes too late, so the history jumps. This repairs only that
// missed prepend, before paint, and never takes the scroll from a reader who moved.

/** What a list showed before a page landed above it: the row the browser would anchor on, and where it was. */
type Mark = {
	readonly row: HTMLElement;
	readonly y: number;
	readonly height: number;
};

/** The lists that are not following their end or restoring a position: never a reason to repair anything. */
const SKIP = "[data-reversed],[data-restoring],[data-scroll-wanted]";

/**
 * Watches the transcript's scrollers and answers the hook `groupRuns`' observer calls for each change: the browser
 * anchored on nothing above the prepend, so the rows in sight are pushed down by the page's own height.
 * `undefined` where the browser does no anchoring at all (there is nothing to repair).
 */
export function watchHistory(signal: AbortSignal): ((record: MutationRecord) => void) | undefined {
	if (typeof CSS === "undefined" || !CSS.supports("overflow-anchor", "auto")) return undefined;
	const marks = new WeakMap<HTMLElement, Mark>();
	const remember = (view: HTMLElement) => {
		marks.delete(view);
		if (view.matches(SKIP) || view.scrollTop < 0 || view.scrollTop > 4 * view.clientHeight) return;
		if (view.scrollHeight - view.clientHeight - view.scrollTop <= 1) return;
		// The edge itself stays put; its successor is the row a page above pushes down.
		const list = view.querySelector("[data-selectable]");
		if (!(list instanceof HTMLElement)) return;
		const rows = [...list.querySelectorAll<HTMLElement>(":scope > [data-row-key]")].slice(0, 6);
		const row = rows[3] ?? rows.at(-1);
		if (row === undefined) return;
		marks.set(view, { row, y: row.offsetTop, height: view.scrollHeight });
	};
	document.addEventListener(
		"scroll",
		(event) => {
			const view = event.target;
			if (view instanceof HTMLElement && view.hasAttribute("data-transcript-scroller")) remember(view);
		},
		{ capture: true, passive: true, signal },
	);
	return (record: MutationRecord) => {
		const list = record.target;
		if (record.type !== "childList" || !(list instanceof HTMLElement)) return;
		if (!list.hasAttribute("data-selectable") || record.nextSibling === null || record.addedNodes.length === 0)
			return;
		const view = list.parentElement;
		if (view === null) return;
		const mark = marks.get(view);
		if (mark === undefined) return;
		marks.delete(view);
		if (view.matches(SKIP) || !view.isConnected || view.clientHeight === 0) return;
		if (mark.row.parentElement !== list) return;
		const before = record.addedNodes[0];
		if (before === undefined || (before.compareDocumentPosition(mark.row) & Node.DOCUMENT_POSITION_FOLLOWING) === 0) {
			return;
		}
		const top = view.scrollTop;
		// Native anchoring worked, or the reader has moved on since.
		if (top < 0 || top > 1) return;
		const growth = mark.row.offsetTop - mark.y;
		if (growth > 1 && Math.abs(view.scrollHeight - mark.height - growth) <= 2) view.scrollTop = top + growth;
	};
}
