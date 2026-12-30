// The phone's page, as an app:
//
// 1. The browser's own bar (the address bar on Android, the status bar of an installed app) is painted in the shell's
//    bar colour: <meta name="theme-color"> is kept at the colour of the frame the title bar stands on, light or dark,
//    as the person changes Appearance or the system does, and again when an installed app comes back from the
//    background. iOS's own status bar style is named where the page has none.
// 2. iOS Safari, installed, ignores interactive-widget=resizes-content: while its keyboard is up it draws the page
//    taller than the room it has. The visual viewport's height and offset are mirrored on the root then, so the title
//    bar and the composer stay inside what is seen. Pinch-zoom is never touched.
// 3. In an installed app, a rightward swipe from the screen's start edge (the 48px Pi's own drawer swipe leaves alone)
//    opens the sidebar drawer, as the app's own gesture, rather than the browser's back. Nothing is pushed on the
//    history: Back still goes back, and a vertical scroll, a horizontal scroller, a field, a text selection and a
//    pinch-zoom are all left alone.

/** The colour of the frame the title bar stands on: the cool near-white in light, the cool near-black in dark. */
export const LIGHT_BAR = "#f6f6f7";
export const DARK_BAR = "#191919";

/** How much shorter the visual viewport must be than the window before the keyboard is taken to be up (px). */
const KEYBOARD_THRESHOLD_PX = 100;

// The start edge, in either direction (RTL is mirrored). 0..EDGE_PREVENT_PX is the bezel strip where iOS WebKit starts
// its own back swipe: a touch there is cancelled when it is no control. EDGE_PREVENT_PX..EDGE_MAX_PX is the near edge,
// where nothing is cancelled until a deliberate swipe is decided. Past EDGE_MAX_PX, Pi's own drawer swipe has it.
const EDGE_PREVENT_PX = 20;
const EDGE_MAX_PX = 48;
const DECIDE_PX = 8;
const MAX_ANGLE_TAN = Math.tan((35 * Math.PI) / 180);
/** How far a swipe must travel toward the far edge to open the drawer (px). */
export const OPEN_DISTANCE_PX = 36;
const FLING_MIN_DISTANCE_PX = 20;
/** How fast a short swipe must go to count as a fling (px/ms). */
export const FLING_VELOCITY_PX_MS = 0.35;
const VELOCITY_WINDOW_MS = 100;

const OWN_DRAG = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="slider"]';
const COMPACT_INTERACTIVE = 'button, a, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"]';

/** The bar colour for a dark page or a light one. */
export function barColor(dark: boolean): string {
	return dark ? DARK_BAR : LIGHT_BAR;
}

/** Whether a swipe that went "along" px toward the far edge, at "velocity" px/ms, opens the drawer. */
export function opensDrawer(along: number, velocity: number): boolean {
	return along >= OPEN_DISTANCE_PX || (along >= FLING_MIN_DISTANCE_PX && velocity >= FLING_VELOCITY_PX_MS);
}

function isDarkMode(): boolean {
	const explicit = document.documentElement.dataset.colorScheme;
	if (explicit === "dark") return true;
	if (explicit === "light") return false;
	return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function isStandalone(): boolean {
	return (
		window.matchMedia("(display-mode: standalone)").matches ||
		window.matchMedia("(display-mode: fullscreen)").matches ||
		(navigator as Navigator & { readonly standalone?: boolean }).standalone === true
	);
}

/** Whether a press target opts out of the browser's own panning. */
function hasTouchActionNone(target: Element, rootEl: Element): boolean {
	for (let element: Element | null = target; element !== null; element = element.parentElement) {
		if (getComputedStyle(element).touchAction === "none") return true;
		if (element === rootEl) break;
	}
	return false;
}

/** Whether something between the press and the dock still has room to scroll toward the start edge. */
function scrollerCanScrollTowardStart(target: Element, rootEl: Element): boolean {
	for (let element: Element | null = target; element !== null && element !== rootEl; element = element.parentElement) {
		if (element.scrollWidth - element.clientWidth < 1) continue;
		const overflowX = getComputedStyle(element).overflowX;
		if (overflowX !== "auto" && overflowX !== "scroll") continue;
		if (Math.abs(element.scrollLeft) > 0.5) return true;
	}
	return false;
}

/** Opens the sidebar drawer as Pi's own ☰ does; false where there is none to open. */
function triggerOpenDrawer(main: HTMLElement): boolean {
	if (document.querySelector("[data-coding-drawer]") !== null) return false;
	const open = document.querySelector<HTMLButtonElement>("[data-coding-rail-open]");
	if (open === null) return false;
	const focused = document.activeElement;
	// The drawer takes the focus as it opens: a field in the chat would take it back.
	if (focused instanceof HTMLElement && main.contains(focused)) focused.blur();
	open.click();
	return true;
}

type EdgeSwipe = {
	readonly id: number;
	readonly startX: number;
	readonly startY: number;
	readonly sign: 1 | -1;
	readonly main: HTMLElement;
	readonly target: Element;
	locked: boolean;
	readonly samples: { readonly at: number; readonly t: number }[];
};

/** Keeps the page's bar colour, keyboard viewport and start-edge swipe in step while it is mounted; the answer takes
 *  all three back. */
export function watchPwa(): () => void {
	const controller = new AbortController();
	const { signal } = controller;
	const rootEl = document.documentElement;

	// --- 1. The bar's colour, and iOS's status bar style ---
	const theme = document.createElement("meta");
	theme.name = "theme-color";
	theme.dataset.shellThemeColor = "";

	let statusBar: HTMLMetaElement | null = null;
	if (document.head.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]') === null) {
		const meta = document.createElement("meta");
		meta.name = "apple-mobile-web-app-status-bar-style";
		meta.content = "default";
		meta.dataset.shellStatusBar = "";
		document.head.append(meta);
		statusBar = meta;
	}

	const syncThemeColor = () => {
		const color = barColor(isDarkMode());
		if (theme.content !== color) theme.content = color;
		// Ours first in the head, ahead of any other theme-colour tag: the browser takes the first.
		if (document.head.firstElementChild !== theme) document.head.prepend(theme);
	};

	syncThemeColor();

	const scheme = window.matchMedia("(prefers-color-scheme: dark)");
	scheme.addEventListener("change", syncThemeColor, { signal });

	const appearance = new MutationObserver(syncThemeColor);
	appearance.observe(rootEl, { attributes: true, attributeFilter: ["data-color-scheme"] });

	// An installed app that comes back from the background or the bfcache re-syncs: the system's scheme may have moved.
	window.addEventListener("pageshow", syncThemeColor, { signal });
	document.addEventListener(
		"visibilitychange",
		() => {
			if (document.visibilityState === "visible") syncThemeColor();
		},
		{ signal },
	);

	// --- 2. iOS Safari's keyboard, on the visual viewport ---
	const coarse = window.matchMedia("(pointer: coarse)");
	const viewport = window.visualViewport;
	let frame = 0;

	const clearKeyboard = () => {
		if (!rootEl.hasAttribute("data-shell-keyboard")) return;
		rootEl.removeAttribute("data-shell-keyboard");
		rootEl.style.removeProperty("--shell-vvh");
		rootEl.style.removeProperty("--shell-vvt");
	};

	const readKeyboard = () => {
		frame = 0;
		if (viewport === null || !coarse.matches || viewport.scale > 1.01) {
			clearKeyboard();
			return;
		}
		// Only when the visual viewport is much shorter than the window: iOS's overlaid keyboard. Where the window itself
		// shrank (Android's resizes-content), this is a no-op.
		if (window.innerHeight - viewport.height > KEYBOARD_THRESHOLD_PX) {
			rootEl.setAttribute("data-shell-keyboard", "");
			rootEl.style.setProperty("--shell-vvh", `${String(Math.round(viewport.height))}px`);
			rootEl.style.setProperty("--shell-vvt", `${String(Math.max(0, Math.round(viewport.offsetTop)))}px`);
		} else {
			clearKeyboard();
		}
	};

	const scheduleKeyboard = () => {
		if (frame === 0) frame = requestAnimationFrame(readKeyboard);
	};

	if (viewport !== null) {
		scheduleKeyboard();
		window.addEventListener("pageshow", scheduleKeyboard, { signal });
		window.addEventListener("resize", scheduleKeyboard, { signal });
		viewport.addEventListener("resize", scheduleKeyboard, { signal });
		viewport.addEventListener("scroll", scheduleKeyboard, { signal });
		window.addEventListener("orientationchange", scheduleKeyboard, { signal });
		document.addEventListener("focusin", scheduleKeyboard, { signal });
		document.addEventListener("focusout", scheduleKeyboard, { signal });
		coarse.addEventListener("change", scheduleKeyboard, { signal });
	}

	// --- 3. The start edge's swipe, in an installed app ---
	const standalone = window.matchMedia("(display-mode: standalone)");
	const fullscreen = window.matchMedia("(display-mode: fullscreen)");

	const syncStandalone = () => {
		if (isStandalone()) rootEl.setAttribute("data-shell-standalone", "");
		else rootEl.removeAttribute("data-shell-standalone");
	};

	syncStandalone();
	standalone.addEventListener("change", syncStandalone, { signal });
	fullscreen.addEventListener("change", syncStandalone, { signal });

	let swipe: EdgeSwipe | null = null;

	const press = (event: TouchEvent) => {
		if (event.touches.length !== 1) {
			swipe = null;
			return;
		}
		if (!isStandalone() || !coarse.matches) return;
		if ((window.visualViewport?.scale ?? 1) > 1.01) return;
		const touch = event.changedTouches[0];
		if (touch === undefined || !(event.target instanceof Element)) return;
		const app = document.querySelector<HTMLElement>('[data-coding-app="phone"]');
		const main = app?.querySelector<HTMLElement>("main") ?? null;
		if (main === null || !main.contains(event.target)) return;
		// Never while the drawer or another dialog is open, and only where there is a drawer to open.
		if (document.querySelector("[data-coding-drawer]") !== null) return;
		if (document.querySelector('[role="dialog"]:not([data-coding-drawer-kept])') !== null) return;
		if (document.querySelector("[data-coding-rail-open]") === null) return;
		// Fields, sliders, a canvas, a text selection being dragged, a scroller with room toward the edge: not ours.
		if (event.target.closest(OWN_DRAG) !== null) return;
		if (hasTouchActionNone(event.target, main)) return;
		if (document.getSelection()?.isCollapsed === false) return;
		if (scrollerCanScrollTowardStart(event.target, main)) return;
		const rtl = getComputedStyle(main).direction === "rtl";
		const sign: 1 | -1 = rtl ? -1 : 1;
		const fromEdge = sign === 1 ? touch.clientX : window.innerWidth - touch.clientX;
		if (fromEdge < 0 || fromEdge >= EDGE_MAX_PX) return;
		// In the tight bezel strip, cancel the browser's own back swipe, but leave the composer's small controls tappable.
		const compact = event.target.closest(COMPACT_INTERACTIVE);
		const isCompact =
			compact !== null &&
			(compact.closest("[data-main-foot]") !== null || compact.getBoundingClientRect().width < 120);
		if (fromEdge <= EDGE_PREVENT_PX && !isCompact && event.cancelable) event.preventDefault();
		swipe = {
			id: touch.identifier,
			startX: touch.clientX,
			startY: touch.clientY,
			sign,
			main,
			target: event.target,
			locked: false,
			samples: [{ at: touch.clientX, t: event.timeStamp }],
		};
	};

	const move = (event: TouchEvent) => {
		if (swipe === null) return;
		if (event.touches.length > 1 || (window.visualViewport?.scale ?? 1) > 1.01) {
			swipe = null;
			return;
		}
		let touch: Touch | undefined;
		for (let at = 0; at < event.changedTouches.length; at += 1) {
			const candidate = event.changedTouches[at];
			if (candidate !== undefined && candidate.identifier === swipe.id) {
				touch = candidate;
				break;
			}
		}
		if (touch === undefined) return;
		const dx = touch.clientX - swipe.startX;
		const dy = touch.clientY - swipe.startY;
		const along = dx * swipe.sign;
		if (!swipe.locked) {
			if (Math.hypot(dx, dy) < DECIDE_PX) return;
			if (along <= 0 || Math.abs(dy) > Math.abs(dx) * MAX_ANGLE_TAN) {
				swipe = null;
				return;
			}
			if (document.getSelection()?.isCollapsed === false || scrollerCanScrollTowardStart(swipe.target, swipe.main)) {
				swipe = null;
				return;
			}
			swipe.locked = true;
		}
		// Ours now: the page does not pan, and no ancestor sees the move.
		if (event.cancelable) event.preventDefault();
		event.stopPropagation();
		swipe.samples.push({ at: touch.clientX, t: event.timeStamp });
		while (swipe.samples.length > 2 && event.timeStamp - swipe.samples[0]!.t > VELOCITY_WINDOW_MS) {
			swipe.samples.shift();
		}
		if (along >= OPEN_DISTANCE_PX) {
			const { main } = swipe;
			swipe = null;
			triggerOpenDrawer(main);
		}
	};

	const release = (event: TouchEvent) => {
		if (swipe === null) return;
		let touch: Touch | undefined;
		for (let at = 0; at < event.changedTouches.length; at += 1) {
			const candidate = event.changedTouches[at];
			if (candidate !== undefined && candidate.identifier === swipe.id) {
				touch = candidate;
				break;
			}
		}
		if (touch === undefined) return;
		const done = swipe;
		swipe = null;
		if (event.type === "touchcancel" || !done.locked) return;
		const along = (touch.clientX - done.startX) * done.sign;
		if (along < FLING_MIN_DISTANCE_PX) return;
		const recent = done.samples.filter((sample) => event.timeStamp - sample.t <= VELOCITY_WINDOW_MS);
		const first = recent[0];
		const last = recent.at(-1);
		const velocity =
			first !== undefined && last !== undefined && last.t > first.t
				? ((last.at - first.at) * done.sign) / (last.t - first.t)
				: 0;
		if (opensDrawer(along, velocity)) triggerOpenDrawer(done.main);
	};

	window.addEventListener("touchstart", press, { capture: true, passive: false, signal });
	window.addEventListener("touchmove", move, { capture: true, passive: false, signal });
	window.addEventListener("touchend", release, { capture: true, passive: true, signal });
	window.addEventListener("touchcancel", release, { capture: true, passive: true, signal });
	document.addEventListener(
		"visibilitychange",
		() => {
			if (document.visibilityState === "hidden") swipe = null;
		},
		{ signal },
	);

	return () => {
		controller.abort();
		appearance.disconnect();
		if (frame !== 0) cancelAnimationFrame(frame);
		swipe = null;
		clearKeyboard();
		rootEl.removeAttribute("data-shell-standalone");
		theme.remove();
		statusBar?.remove();
	};
}
