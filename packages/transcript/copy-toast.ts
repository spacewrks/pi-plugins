// A quiet word in the corner when ⌘L (Ctrl+L) copied the session's link, so a person knows the key worked.

/** The toast's words, from the page's language. */
export type ToastText = () => string;

/** How long the toast stays, in ms. */
export const TOAST_MS = 1600;

/** How long the toast takes to fade, in ms: the same as the sheet's transition, and the wait before its node goes. */
export const FADE_MS = 200;

/**
 * Shows `text()` when `keydown` is the browser's copy-link key in a session. Answers the stop: the listener goes and
 * so does the toast.
 */
export function watchCopyLinkToast(text: ToastText): () => void {
	let toast: HTMLDivElement | null = null;
	let timer = 0;
	let gone = 0;
	const hide = () => {
		if (toast === null) return;
		delete toast.dataset.open;
		// Once it has faded, its node leaves the page: nothing of this plugin's is left in it between two showings.
		gone = window.setTimeout(() => {
			toast?.remove();
			toast = null;
		}, FADE_MS);
	};
	const show = () => {
		window.clearTimeout(timer);
		window.clearTimeout(gone);
		if (toast === null) {
			toast = document.createElement("div");
			toast.dataset.swToast = "";
			toast.setAttribute("role", "status");
			toast.setAttribute("aria-live", "polite");
			document.body.append(toast);
		}
		toast.textContent = text();
		toast.dataset.open = "";
		timer = window.setTimeout(hide, TOAST_MS);
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.repeat || event.shiftKey || event.altKey) return;
		if (!event.metaKey && !event.ctrlKey) return;
		if (event.key.toLowerCase() !== "l") return;
		// Only where a session's link is the one the key copies.
		if (document.querySelector("[data-transcript]") === null) return;
		show();
	};
	window.addEventListener("keydown", onKeyDown, true);
	return () => {
		window.removeEventListener("keydown", onKeyDown, true);
		window.clearTimeout(timer);
		window.clearTimeout(gone);
		toast?.remove();
		toast = null;
	};
}
