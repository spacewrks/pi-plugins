// Consecutive settled runs of work, as one line: "3 runs · 12 steps" with a pill per run that opens that run's
// steps, as Pi's own line would.
//
// Only Pi's activity lines are grouped (`[data-transcript-activity]` inside a `[data-row-key]` row). Any other row
// breaks a batch and is never touched: an answer, a message, and — as important — another plugin's entry rendered in
// the transcript, such as spacewrks.interrupt's job line (`JobEntry`) and its ended line (`JobEndedLine`). Those
// rows keep their own look, their own buttons and their own state; this file neither hides them nor moves them.
//
// The grouping rules are pure (`batches`, `summarize`), the painting is here.

import { watchHistory } from "./history.ts";

/** A run's own words, as the page's language says them. */
export type RunTexts = {
	/** The summary line: `runs` runs that took `steps` steps (`steps` 0 when no run said). */
	readonly summary: (runs: number, steps: number) => string;
	/** A pill, for its tooltip and as words of its own ("Run 2: 1.4s"). */
	readonly run: (run: number, time: string) => string;
	/** What pressing a pill does, read aloud ("Show the steps of run 2 (1.4s)"). */
	readonly open: (run: number, time: string) => string;
};

/** Pi's line of a run's work. */
export const ACTIVITY = "[data-transcript-activity]";

/** The lists of rows a transcript draws. */
export const LIST = "[data-transcript-scroller] [data-selectable]";

/** One row of such a list. */
export const ROW = "[data-row-key]";

/** The attribute this plugin puts on a row it folded into a summary. */
export const RUN = "data-sw-run";

/** The attribute of a summary line, and of its pills. */
export const SUMMARY = "data-sw-summary";
const TIMES = "data-sw-times";
const TIME = "data-sw-time";

/** What a settled run says: how long it took, how many steps it took, and whether any of them failed. */
export type RunFacts = {
	/** The run's own time, as Pi wrote it ("" when it wrote none). */
	readonly time: string;
	/** Its steps, 0 when they can't be counted. */
	readonly steps: number;
	readonly failed: boolean;
};

/** A run as the page has it: what it says, and the elements that make it (kept to paint and to press). */
export type Run = RunFacts & { readonly row: HTMLElement; readonly line: HTMLElement };

/**
 * The runs of `items` one after another, in order: `undefined` (a row that is not a settled run) ends a batch. A
 * batch of one is no group: two lines are the least worth folding.
 */
export function batches<T>(items: readonly (T | undefined)[]): T[][] {
	const found: T[][] = [];
	let batch: T[] = [];
	for (const item of items) {
		if (item === undefined) {
			batch = [];
			continue;
		}
		batch.push(item);
		if (batch.length === 2) found.push(batch);
	}
	return found;
}

/** How many steps `runs` took, and whether every one of them said how many it took. */
export function stepsOf(runs: readonly RunFacts[]): { readonly steps: number; readonly known: boolean } {
	let steps = 0;
	let known = runs.length > 0;
	for (const run of runs) {
		if (run.steps <= 0) known = false;
		steps += Math.max(0, run.steps);
	}
	return { steps, known };
}

/** Whether a batch may be folded at all: one failure keeps its line, with its warning, in sight. */
export function foldable(runs: readonly RunFacts[]): boolean {
	return runs.length >= 2 && runs.every((run) => !run.failed);
}

/** The words of a folded batch, and the runs it folds. */
export function summarize(runs: readonly RunFacts[], texts: RunTexts): string {
	const { steps, known } = stepsOf(runs);
	return texts.summary(runs.length, known ? steps : 0);
}

/**
 * How many steps a settled run's line holds, read from Elanor's Ticker: one item per step, then the run's own ("Ran 2
 * scripts", "Thought") as the newest. `undefined` while the track rolls: a leaving item is in it then (an item whose
 * words were replaced, such as a streaming step's by its committed ones), and that one is no step of this run. A count
 * taken through a roll is one too many, so the row is left alone until the roll lands — the removal of the leaving item
 * is a change this file watches for.
 */
export function stepsInTrack(track: HTMLElement): number | undefined {
	// Elanor's drum sets the track's own transition for the length of a roll and clears it in the same commit that takes
	// the leaving item out: the one state in which the track holds an item the run doesn't have.
	if (track.style.transition !== "") return undefined;
	return Math.max(0, track.children.length - 1);
}

/**
 * A row's settled run, read from the page: its activity line, the newest item's words, and its own time. `undefined`
 * for a row that is not a settled run at all — an answer, a message, or another plugin's entry, which this file then
 * leaves exactly as it is — and for a run whose line is still rolling, whose step count is not yet its own.
 */
export function readRun(row: HTMLElement): Run | undefined {
	const line = row.querySelector<HTMLElement>(ACTIVITY);
	if (line === null) return undefined;
	// A run that is going on is no summary: its words change with every step.
	if (line.hasAttribute("data-active") || line.closest("[data-active]") !== null) return undefined;
	if (line.querySelector("[data-transcript-working]") !== null) return undefined;
	const item = line.querySelector("[data-current]");
	if (item === null) return undefined;
	const failed = item.querySelector('[data-semantic="negative"]') !== null;
	const track = item.parentElement;
	const steps = track === null ? 0 : stepsInTrack(track);
	if (steps === undefined) return undefined;
	// The line's end shows the run's time, and the chevron that opens its steps: `aria-hidden`, so the line is named
	// by its words alone.
	const end = line.lastElementChild;
	const time = end !== null && end !== item && end.hasAttribute("aria-hidden") ? (end.textContent ?? "").trim() : "";
	return { row, line, time, steps, failed };
}

/** One folded batch: its rows, its summary line, and the words it was made of. */
type Group = {
	readonly rows: readonly HTMLElement[];
	readonly summary: HTMLElement;
	readonly signature: string;
};

/** What the summary of `batch` would say, and what its rows are: enough to know whether it must be made again. */
function signatureOf(batch: readonly Run[]): string {
	return batch.map((run) => `${run.time}|${run.steps}|${run.failed ? 1 : 0}`).join(",");
}

/** Whether `group` still stands for `batch`: the same rows, of the same words. */
function holds(group: Group, batch: readonly Run[]): boolean {
	if (!group.summary.isConnected) return false;
	if (group.rows.length !== batch.length) return false;
	return batch.every((run, i) => group.rows[i] === run.row) && group.signature === signatureOf(batch);
}

/** The summary line of `batch`: its words, then a pill per run that presses Pi's own line. */
function summaryOf(batch: readonly Run[], texts: RunTexts): { summary: HTMLElement; rows: HTMLElement[] } {
	const summary = document.createElement("div");
	summary.setAttribute(SUMMARY, "");
	const label = document.createElement("span");
	label.setAttribute("data-sw-summary-label", "");
	label.textContent = summarize(batch, texts);
	const times = document.createElement("span");
	times.setAttribute(TIMES, "");
	batch.forEach((run, i) => {
		const words = run.time === "" ? `#${i + 1}` : run.time;
		const pill = run.line.matches("button") ? document.createElement("button") : document.createElement("span");
		if (pill instanceof HTMLButtonElement) {
			pill.type = "button";
			pill.addEventListener("click", () => run.line.click());
		}
		pill.setAttribute(TIME, "");
		pill.textContent = words;
		pill.title = texts.run(i + 1, words);
		pill.setAttribute("aria-label", texts.open(i + 1, words));
		times.append(pill);
	});
	summary.append(label, times);
	return { summary, rows: batch.map((run) => run.row) };
}

/** Takes `group` off the page, and every row of it back as Pi drew it. */
function reset(group: Group): void {
	group.summary.remove();
	for (const row of group.rows) row.removeAttribute(RUN);
}

/**
 * A list is following its end when nothing says the reader moved: no reversed list, no restore under way, no scroll
 * asked for, and no "to the end" button shown.
 */
function following(view: HTMLElement): boolean {
	return (
		!view.matches("[data-reversed],[data-restoring],[data-scroll-wanted]") &&
		view.parentElement?.querySelector("[data-transcript-to-end][data-shown]") === null
	);
}

/**
 * Folding a batch makes the list shorter, and the browser clamps `scrollTop` with it. If the list is at its end, it
 * must stay there: only that exact clamp is repaired, never a restored position or a reader's own scroll.
 */
function preserveEnd(view: HTMLElement, before: number, signal: AbortSignal): void {
	if (signal.aborted) return;
	const clamp = view.scrollTop;
	if (clamp >= before || Math.abs(clamp + view.clientHeight - view.scrollHeight) > 1) return;
	const onScroll = () => {
		if (view.scrollTop === clamp && clamp + view.clientHeight < view.scrollHeight && following(view)) {
			view.scrollTop = view.scrollHeight;
		}
	};
	view.addEventListener("scroll", onScroll, { once: true, capture: true, signal });
	// Two frames: one for the clamp the browser makes, one for its own anchoring pass. Both frames are cancelled, and the
	// listener taken out, as soon as this watch stops: a page that went leaves no frame of work behind.
	const finish = () => view.removeEventListener("scroll", onScroll, true);
	let inner: number | undefined;
	const outer = requestAnimationFrame(() => {
		inner = requestAnimationFrame(() => {
			inner = undefined;
			finish();
			signal.removeEventListener("abort", cancel);
		});
	});
	const cancel = () => {
		cancelAnimationFrame(outer);
		if (inner !== undefined) cancelAnimationFrame(inner);
		inner = undefined;
		finish();
	};
	signal.addEventListener("abort", cancel, { once: true });
}

/** Whether a change under `node` may change what is grouped: a row, a run's line, or the working mark's going. */
function relevant(node: Node): boolean {
	if (node instanceof Element) {
		if (node.matches("[data-sw-summary]")) return false;
		return (
			node.matches(`${ROW},${ACTIVITY},[data-transcript-working],[data-selectable]`) ||
			node.querySelector(ROW) !== null
		);
	}
	return false;
}

/**
 * Folds consecutive settled runs into one line, now and at every change that may make a new batch, and answers the
 * stop: every summary goes, and every row is Pi's again.
 */
export function groupRuns(texts: RunTexts): () => void {
	const lifetime = new AbortController();
	const history = watchHistory(lifetime.signal);
	const groups = new Map<HTMLElement, Group>();
	/**
	 * Drains the changes queued so far, handing each to the history repair and to nobody else: a summary of ours and its
	 * row's marks are changes this file made, and looking at them again would only read what `update` has just read.
	 * Anything a person or Pi did before them is in the DOM `update` just read, so nothing is lost by draining it too.
	 */
	const drain = () => {
		for (const record of observer.takeRecords()) history?.(record);
	};
	const update = () => {
		if (lifetime.signal.aborted) return;
		const next = new Map<HTMLElement, Run[]>();
		const ends = new Map<HTMLElement, number>();
		const remember = (row: HTMLElement) => {
			const view = row.closest<HTMLElement>("[data-transcript-scroller]");
			if (view === null || ends.has(view) || !following(view)) return;
			if (Math.abs(view.scrollTop + view.clientHeight - view.scrollHeight) <= 1) ends.set(view, view.scrollTop);
		};
		for (const list of document.querySelectorAll(LIST)) {
			const runs: (Run | undefined)[] = [];
			for (const row of list.querySelectorAll<HTMLElement>(`:scope > ${ROW}`)) runs.push(readRun(row));
			for (const batch of batches(runs)) {
				if (!foldable(batch)) continue;
				const first = batch[0];
				if (first !== undefined) next.set(first.row, batch);
			}
		}
		for (const [first, group] of groups) {
			const batch = next.get(first);
			if (batch !== undefined && holds(group, batch)) continue;
			remember(first);
			reset(group);
			groups.delete(first);
		}
		for (const [first, batch] of next) {
			if (groups.has(first)) continue;
			remember(first);
			const { summary, rows } = summaryOf(batch, texts);
			first.prepend(summary);
			for (const row of rows) row.setAttribute(RUN, "");
			groups.set(first, { rows, summary, signature: signatureOf(batch) });
		}
		drain();
		for (const [view, before] of ends) preserveEnd(view, before, lifetime.signal);
	};
	const observer = new MutationObserver((records) => {
		for (const record of records) history?.(record);
		for (const record of records) {
			if (record.type === "attributes") {
				if (record.attributeName !== "data-active" && record.attributeName !== "data-status") continue;
				if (!(record.target instanceof Element) || !record.target.matches(ACTIVITY)) continue;
				update();
				return;
			}
			if (
				record.target instanceof Element &&
				record.target.closest("[data-transcript-activity][data-active]") !== null
			) {
				continue;
			}
			for (const node of [...record.addedNodes, ...record.removedNodes]) {
				if (!relevant(node)) continue;
				update();
				return;
			}
		}
	});
	observer.observe(document.body, {
		subtree: true,
		childList: true,
		characterData: false,
		attributeFilter: ["data-active", "data-status"],
	});
	update();
	return () => {
		lifetime.abort();
		observer.disconnect();
		observer.takeRecords();
		for (const group of groups.values()) reset(group);
		groups.clear();
	};
}
