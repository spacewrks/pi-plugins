// Where a link goes, on hover or focus, and a button that copies it: one small popover, drawn beside the page and
// never inside it. Nothing is inserted into a message or an editor (which would move the caret and break undo), and the
// link keeps its own press, its own focus and its own menu.
//
// A link drawn as a link is read where it is; a URL written as plain words in a message is found by hit-testing its
// text nodes, and only outside anything editable.

/** What the popover says, in the page's language. */
export type LinkTexts = {
	/** Its name, for a screen reader ("Link preview"). */
	readonly preview: string;
	/** The copy button's label ("Copy link"). */
	readonly copy: string;
	/** The same once it copied ("Copied"). */
	readonly copied: string;
};

/** The links worth a preview: two schemes, nothing a person can't follow. */
const LINKABLE = /^https?:$/;

/** A URL written in a message's words. */
const URL = /https?:\/\/[^\s<>"`]+/gi;

/** A transcript row: the most a hit-test ever walks, and never the whole list of them. */
const ROW = "[data-row-key]";

/**
 * The smallest box worth walking for an address under the pointer: the paragraph the pointer is in, else its list item,
 * quote or code block; the row itself when the message draws no paragraph.
 */
const TEXT = "p, li, blockquote, pre";

/** What an address starts with: a box of words without it is no reason to walk any of them. */
const SAYS_URL = "http";

/** The links of a transcript, wherever a message draws one. */
const ANCHOR = "[data-transcript] a[href]";

/** The URL `node`'s words show at (`x`, `y`), and the box it takes there, without touching the text. */
function textLink(
	node: HTMLElement,
	x: number,
	y: number,
): { readonly url: string; readonly rect: DOMRect } | undefined {
	const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
	for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
		for (const match of (text.textContent ?? "").matchAll(URL)) {
			const found = match[0];
			const at = match.index;
			if (found === undefined || at === undefined) continue;
			// A sentence's comma and a bracket that closes the prose are no part of the address.
			const url = found.replace(/[.,;!?]+$/, "").replace(/\)$/, (end) => (found.includes("(") ? end : ""));
			const range = document.createRange();
			range.setStart(text, at);
			range.setEnd(text, at + url.length);
			for (const rect of range.getClientRects()) {
				if (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom) return { url, rect };
			}
		}
	}
	return undefined;
}

/**
 * Watches the transcript's links and answers the stop: the popover goes, every listener goes, and no timer is left.
 */
export function watchLinkPreview(texts: LinkTexts): () => void {
	const lifetime = new AbortController();
	const options = { signal: lifetime.signal, capture: true };
	const pop = document.createElement("div");
	pop.dataset.swLinkPreview = "";
	pop.setAttribute("role", "group");
	pop.setAttribute("aria-label", texts.preview);
	const label = document.createElement("span");
	const copy = document.createElement("button");
	copy.type = "button";
	copy.setAttribute("aria-label", texts.copy);
	pop.append(label, copy);
	let owner: HTMLElement | undefined;
	let timer = 0;
	let feedback = 0;
	const close = () => {
		clearTimeout(timer);
		timer = 0;
		clearTimeout(feedback);
		owner = undefined;
		pop.remove();
	};
	const leave = () => {
		if (owner === undefined || timer !== 0) return;
		timer = window.setTimeout(close, 240);
	};
	const hold = () => {
		clearTimeout(timer);
		timer = 0;
	};
	const show = (element: HTMLElement, url: string, rect: DOMRect) => {
		hold();
		if (owner === element && label.textContent === url) return;
		close();
		owner = element;
		label.textContent = url;
		delete copy.dataset.copied;
		copy.setAttribute("aria-label", texts.copy);
		document.body.append(pop);
		const x = rect.left + (rect.width - pop.offsetWidth) / 2;
		pop.style.left = `${Math.max(8, Math.min(x, window.innerWidth - pop.offsetWidth - 8))}px`;
		const top = rect.top - pop.offsetHeight - 5;
		pop.style.top = `${top >= 8 ? top : rect.bottom + 5}px`;
	};
	const anchorOf = (target: EventTarget | null): HTMLAnchorElement | undefined => {
		if (!(target instanceof Element)) return undefined;
		const link = target.closest<HTMLAnchorElement>(ANCHOR);
		return link === null || !LINKABLE.test(link.protocol) ? undefined : link;
	};
	document.addEventListener(
		"pointerover",
		(event) => {
			if (event.pointerType === "touch" || event.buttons !== 0) return;
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (pop.contains(target)) {
				hold();
				return;
			}
			const link = anchorOf(target);
			if (link !== undefined) {
				show(link, link.href, link.getBoundingClientRect());
				return;
			}
			leave();
		},
		options,
	);
	document.addEventListener(
		"pointermove",
		(event) => {
			if (event.pointerType === "touch" || event.buttons !== 0) return;
			const target = event.target;
			if (!(target instanceof Element) || target.closest("a[href]") !== null) return;
			// One row at a time, and one box of words inside it: a transcript holds hundreds of rows, and walking all of
			// their words at every move of the pointer would cost the page its frames.
			const row = target.closest<HTMLElement>(ROW);
			if (row === null || row.closest("[data-transcript]") === null || row.isContentEditable) return;
			const text = target.closest<HTMLElement>(TEXT) ?? row;
			if (text.isContentEditable) return;
			// The cheapest test of all comes first: a box of words that says no address is nothing to walk, and most say none.
			if (!(text.textContent ?? "").includes(SAYS_URL)) return leave();
			const hit = textLink(text, event.clientX, event.clientY);
			if (hit !== undefined) {
				show(text, hit.url, hit.rect);
				return;
			}
			leave();
		},
		options,
	);
	document.addEventListener(
		"focusin",
		(event) => {
			const link = anchorOf(event.target);
			if (link !== undefined) show(link, link.href, link.getBoundingClientRect());
			else if (event.target !== copy) close();
		},
		options,
	);
	document.addEventListener(
		"keydown",
		(event) => {
			if (owner === undefined) return;
			if (event.key === "Escape") {
				if (document.activeElement === copy) owner.focus({ preventScroll: true });
				close();
			} else if (event.key === "Tab" && !event.shiftKey && event.target === owner && owner.matches("a")) {
				event.preventDefault();
				copy.focus({ preventScroll: true });
			} else if (event.key === "Tab" && event.target === copy) {
				owner.focus({ preventScroll: true });
				if (event.shiftKey) event.preventDefault();
				close();
			}
		},
		options,
	);
	// The press puts the link's own press out of it: copying is no navigation.
	copy.addEventListener("pointerdown", (event) => event.preventDefault(), options);
	copy.addEventListener(
		"click",
		() => {
			const url = label.textContent;
			if (url === null || url === "") return;
			void navigator.clipboard.writeText(url).then(
				() => {
					if (owner === undefined || label.textContent !== url) return;
					copy.dataset.copied = "";
					copy.setAttribute("aria-label", texts.copied);
					clearTimeout(feedback);
					feedback = window.setTimeout(() => {
						delete copy.dataset.copied;
						copy.setAttribute("aria-label", texts.copy);
					}, 1200);
				},
				() => {
					// No clipboard here: the words are the text to copy by hand.
					if (label.textContent === url) window.getSelection()?.selectAllChildren(label);
				},
			);
		},
		options,
	);
	document.addEventListener(
		"scroll",
		(event) => {
			if (owner !== undefined && event.target !== label) close();
		},
		options,
	);
	document.addEventListener(
		"pointerout",
		(event) => {
			if (event.relatedTarget === null) leave();
		},
		options,
	);
	window.addEventListener("resize", close, options);
	window.addEventListener("blur", close, options);
	return () => {
		lifetime.abort();
		close();
	};
}
