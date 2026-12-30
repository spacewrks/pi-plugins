// Pi's working mark, drawn as a bounded game of Life: a 3×3 board on the comet's three lights, never still, never
// empty. One clock for every mark on the page, no render and no node per beat: each frame is nine box shadows on the
// mark's own dot. The board is pure here (so its rules are testable); `watchThinking` finds the marks and paints them.
//
// The mark a page draws (`WorkingMark`'s token: `span[data-working][aria-hidden="true"]`) keeps its place, its
// accessible name and its size: only its look changes, so it sits as cleanly in a chip (spacewrks.interrupt's jobs bar)
// as in a transcript line or a sidebar row.

/** The board's cells, row by row: 0 1 2 / 3 4 5 / 6 7 8. */
export const CELLS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8];

/** Each cell's neighbours on the bounded board (Life's, on a 3×3 world with no wrap). */
export const NEIGHBOURS: readonly (readonly number[])[] = CELLS.map((cell) =>
	CELLS.filter(
		(other) =>
			other !== cell &&
			Math.abs((cell % 3) - (other % 3)) <= 1 &&
			Math.abs(Math.floor(cell / 3) - Math.floor(other / 3)) <= 1,
	),
);

/** The cells of `board` that are alive. */
export function liveCells(board: number): number[] {
	return CELLS.filter((cell) => (board & (1 << cell)) !== 0);
}

/** `board` after one beat: Life's three neighbours born a cell, two kept. */
export function evolve(board: number): number {
	let next = 0;
	for (const cell of CELLS) {
		const alive = (board & (1 << cell)) !== 0;
		const around = (NEIGHBOURS[cell] ?? []).reduce((n, other) => n + ((board >> other) & 1), 0);
		if (around === 3 || (around === 2 && alive)) next |= 1 << cell;
	}
	return next;
}

/** The least cells a seeded board has: a single flash reads as a glitch, not as life. */
export const SEED_MIN = 3;

/** A board to start over from: not blank, not one of `last` (the newest boards, so the pattern visibly moves on). */
export function seedBoard(random: () => number, last: readonly number[]): number {
	for (let tries = 0; tries < 64; tries++) {
		let board = 0;
		for (const cell of CELLS) if (random() < 0.45) board |= 1 << cell;
		if (board !== 0 && !last.includes(board) && liveCells(board).length >= SEED_MIN) return board;
	}
	// A random source that never lands on a lively board: the middle row, which is a line of three.
	return 0b000111000;
}

/** The distance between two cells, and so the room a mark needs: three cells and two gaps. */
const STEP = {
	before: "calc(-1 * var(--sw-transcript-life-step))",
	none: "0px",
	after: "var(--sw-transcript-life-step)",
} as const;

/** Where each cell sits, in the order `box-shadow` paints them. */
export const POSITIONS: readonly string[] = CELLS.map(
	(cell) =>
		`${cell % 3 === 0 ? STEP.before : cell % 3 === 1 ? STEP.none : STEP.after} ${
			cell < 3 ? STEP.before : cell < 6 ? STEP.none : STEP.after
		}`,
);

/** The comet's three lights, the first for the head of the pattern. */
export const COLORS: readonly string[] = [
	"var(--sw-transcript-life-coral)",
	"var(--sw-transcript-life-blue)",
	"var(--sw-transcript-life-gold)",
];

/** How many boards are remembered, so a seed never repeats one of them. */
const HISTORY_MAX = 4;

/**
 * One frame of `board` as it came from `previous`: its shadows, and the cell the coral leads from (`head`, carried
 * to the next beat). Coral leads the newest growth, so a reader sees where the pattern went.
 */
export function frameOf(
	board: number,
	previous: number,
	head: number,
): {
	readonly frame: string;
	readonly head: number;
} {
	const live = liveCells(board);
	const born = live.filter((cell) => (previous & (1 << cell)) === 0);
	const lead = born[0] ?? live.find((cell) => cell > head) ?? live[0] ?? 0;
	const order = live.slice(live.indexOf(lead)).concat(live.slice(0, live.indexOf(lead)));
	const frame = POSITIONS.map((position, cell) => {
		const rank = order.indexOf(cell);
		const color = rank < 0 ? "transparent" : (COLORS[rank === 0 ? 0 : 1 + ((rank - 1) % 2)] ?? "transparent");
		return `${position} 0 ${color}`;
	}).join(",");
	return { frame, head: lead };
}

/**
 * One mark's board: each beat paints the next frame through `paint` (a CSS custom property on the mark), starting
 * over from a fresh lively board whenever Life would die out or repeat itself.
 */
export class LifeMark {
	readonly #paint: (frame: string) => void;
	readonly #random: () => number;
	#board = 0;
	#head = 0;
	#history: number[] = [];

	constructor(paint: (frame: string) => void, random: () => number = Math.random) {
		this.#paint = paint;
		this.#random = random;
	}

	/** The cells alive now. */
	get board(): number {
		return this.#board;
	}

	/** One beat: evolves, starts over when it must, and paints. */
	step(): void {
		let next = evolve(this.#board);
		if (next === 0 || this.#history.includes(next)) next = seedBoard(this.#random, this.#history);
		const { frame, head } = frameOf(next, this.#board, this.#head);
		this.#board = next;
		this.#head = head;
		this.#history.push(next);
		if (this.#history.length > HISTORY_MAX) this.#history.shift();
		this.#paint(frame);
	}
}

/**
 * The marks the page draws and the one clock that beats them: each key (a mark's element) keeps its own board, and
 * `clear` lets every one of them go at once, so nothing a page stopped is painted again.
 */
export class LifeMarks {
	readonly #marks = new Map<object, LifeMark>();
	readonly #random: () => number;

	constructor(random: () => number = Math.random) {
		this.#random = random;
	}

	/** How many marks are painted. */
	get size(): number {
		return this.#marks.size;
	}

	/** The keys of the marks painted, in the order they came. */
	keys(): object[] {
		return [...this.#marks.keys()];
	}

	/** Paints `key`'s mark from now on through `paint`, and beats it once at once. */
	add(key: object, paint: (frame: string) => void): void {
		if (this.#marks.has(key)) return;
		const mark = new LifeMark(paint, this.#random);
		this.#marks.set(key, mark);
		mark.step();
	}

	/** Lets `key` go; answers whether it had a mark. */
	drop(key: object): boolean {
		return this.#marks.delete(key);
	}

	/** One beat of every mark. */
	beat(): void {
		for (const mark of this.#marks.values()) mark.step();
	}

	/** Lets every mark go; answers how many there were. */
	clear(): number {
		const count = this.#marks.size;
		this.#marks.clear();
		return count;
	}
}

/** What a page draws for a working agent. */
export const WORKING = 'span[data-working][aria-hidden="true"]';

/** How long one beat lasts, in ms: a pattern a reader can follow, quicker than a spinner. */
export const BEAT_MS = 220;

/** Whether the board should move now: not on a page nobody looks at, and not for a reader who asked for less motion. */
export function movesNow(hidden: boolean, reduced: boolean): boolean {
	return !hidden && !reduced;
}

/**
 * Paints every working mark on the page (and every one that comes), on one clock. Answers the stop: it puts every mark
 * back as Pi drew it, stops the clock and lets the page be.
 */
export function watchThinking(): () => void {
	const marks = new LifeMarks();
	const motion = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : undefined;
	let clock: number | undefined;
	const clear = (node: HTMLElement) => {
		marks.drop(node);
		node.removeAttribute("data-sw-life");
		node.style.removeProperty("--sw-transcript-life-frame");
	};
	const sync = () => {
		for (const key of marks.keys()) {
			const node = key as HTMLElement;
			if (!node.isConnected || !node.matches(WORKING)) clear(node);
		}
		const run = marks.size > 0 && movesNow(document.hidden, motion?.matches === true);
		if (run && clock === undefined) clock = window.setInterval(() => marks.beat(), BEAT_MS);
		if (!run && clock !== undefined) {
			window.clearInterval(clock);
			clock = undefined;
		}
	};
	const add = (node: HTMLElement) => {
		marks.add(node, (frame) => {
			if (!node.isConnected) return;
			node.style.setProperty("--sw-transcript-life-frame", frame);
			node.setAttribute("data-sw-life", "");
		});
	};
	const scan = (root: Element) => {
		if (root.matches(WORKING)) add(root as HTMLElement);
		if (root.childElementCount > 0) for (const node of root.querySelectorAll(WORKING)) add(node as HTMLElement);
	};
	const observer = new MutationObserver((records) => {
		let changed = false;
		for (const record of records) {
			if (record.type === "attributes") {
				if (record.target instanceof HTMLElement && record.target.matches(WORKING)) {
					add(record.target);
					changed = true;
				}
				continue;
			}
			for (const node of record.addedNodes) {
				if (!(node instanceof HTMLElement)) continue;
				scan(node);
				changed = true;
			}
			if (marks.size > 0 && record.removedNodes.length > 0) changed = true;
		}
		if (changed) sync();
	});
	for (const node of document.querySelectorAll(WORKING)) add(node as HTMLElement);
	observer.observe(document.body, { subtree: true, childList: true, attributeFilter: ["data-working"] });
	document.addEventListener("visibilitychange", sync);
	motion?.addEventListener("change", sync);
	sync();
	return () => {
		observer.disconnect();
		document.removeEventListener("visibilitychange", sync);
		motion?.removeEventListener("change", sync);
		if (clock !== undefined) window.clearInterval(clock);
		clock = undefined;
		for (const key of marks.keys()) clear(key as HTMLElement);
		marks.clear();
	};
}
