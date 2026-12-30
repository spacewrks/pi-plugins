// A message's uploaded pictures and movies, seen where they were said: each file mention of a sent message becomes a
// small crisp preview (its bytes asked of Files, for that path only, from the reader's own sign-in), with a movie
// opening a player of the native kind. The mention itself stays: it is what the agent read, it opens the file's pane,
// and it is copied as `@upload 2`.
//
// Where the bytes come from: a file the composer uploaded (a file right in the place's uploads folder) is read through
// Files' download route, bounded and image-typed before any of it is decoded; a file just attached in this page, whose
// upload has not landed yet, comes from the bytes the page still holds (media.ts). Nothing else is looked at: a path
// mentioned in prose is never resolved, so a message can't be made to read a file it doesn't carry.

import { type FacetSelf, pathParts, type SessionId, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { Files } from "@earendil-works/pi-roam/v1/files";
import { type ConversationKey, conversationKey, inputMentions } from "@earendil-works/pi-roam/v1/harness";
import { AgentConversation, ChatEntry } from "@earendil-works/pi-roam/v1/sessions";
import { type EntryRecord, pageHold, useAction, useHeld } from "@earendil-works/pi-roam/v1/web";
import { useEffect, useState } from "react";
import { fileName, isUploadPath, LOCAL_MEDIA_MS, localMedia, mediaKind } from "./media.ts";

/** The mention type a file is. */
const FILE = "pi.files.file";

/** Pi's own chip of such a mention, in a message. */
const LOOK = `button[data-mention-open="${FILE}"]`;

/** What a preview says: what it opens, and what the player's own button is. */
export type MediaTexts = {
	readonly close: string;
	readonly video: string;
	readonly image: string;
};

/** The previews' own words: a tray made outside a render (an effect) has no translation of its own to read. */
const TEXTS: MediaTexts = { close: "Close video", video: "Video", image: "Image" };

/** The chip whose picture comes from elsewhere: the tray's thumbnail, when the message has a tray. */
const targets = new WeakMap<HTMLButtonElement, HTMLButtonElement>();

/** The most bytes a preview decodes: a larger "picture" is no thumbnail. */
const MAX_BYTES = 8 * 1024 * 1024;

/** The types a preview draws, as the download route names them. */
const TYPES = /^image\/(?:png|jpeg|webp|gif|avif)$/i;

/** The plugin on the page: the previews of every transcript it draws. */
export function media(self: FacetSelf): void {
	pageHold(self, Media);
}

/**
 * Paints `button` as `source` (a blob of a draft's own file, or the address of a landed one): a picture as its
 * background, a movie as itself behind a play mark, pressed for the player. Answers the undo, which takes everything
 * this painted off the page, including the player.
 */
export function paint(button: HTMLButtonElement, source: Blob | string, texts: MediaTexts): () => void {
	const movie = typeof source === "string";
	const src = movie ? source : URL.createObjectURL(source);
	const name = button.dataset.name ?? (movie ? texts.video : texts.image);
	let video: HTMLVideoElement | undefined;
	let dialog: HTMLDialogElement | undefined;
	const open = (event: MouseEvent) => {
		if (video === undefined || video.error !== null) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		const sheet = document.createElement("dialog");
		sheet.dataset.swPlayer = "";
		sheet.ariaLabel = name;
		const player = document.createElement("video");
		player.controls = true;
		player.playsInline = true;
		player.src = src;
		const close = document.createElement("button");
		close.textContent = "×";
		close.ariaLabel = texts.close;
		close.addEventListener("click", () => sheet.close());
		sheet.addEventListener("click", (event_) => {
			if (event_.target === sheet) sheet.close();
		});
		sheet.addEventListener("close", () => {
			player.pause();
			player.removeAttribute("src");
			player.load();
			sheet.remove();
		});
		sheet.append(player, close);
		document.body.append(sheet);
		sheet.showModal();
		void player.play().catch(() => {});
		dialog = sheet;
	};
	if (movie) {
		video = document.createElement("video");
		video.muted = true;
		video.playsInline = true;
		video.preload = "metadata";
		video.addEventListener("loadedmetadata", () => {
			if (video === undefined) return;
			video.currentTime = Math.min(0.1, video.duration / 2) || 0;
		});
		video.addEventListener("loadeddata", () => {
			button.dataset.swPreview = "video";
		});
		video.addEventListener("error", () => {
			delete button.dataset.swPreview;
			video?.remove();
		});
		video.src = src;
		button.append(video);
		button.addEventListener("click", open, true);
	} else {
		button.style.setProperty("--sw-transcript-preview", `url("${src}")`);
		button.dataset.swPreview = "ready";
	}
	return () => {
		dialog?.close();
		dialog = undefined;
		button.removeEventListener("click", open, true);
		if (video !== undefined) {
			video.removeAttribute("src");
			video.load();
			video.remove();
			video = undefined;
		}
		if (!movie) URL.revokeObjectURL(src);
		button.style.removeProperty("--sw-transcript-preview");
		delete button.dataset.swPreview;
	};
}

/** A message's uploads, as the previews need them: Pi's chip, and the file it names. */
type Upload = { readonly chip: HTMLButtonElement; readonly path: string; readonly machine: MachineId };

/** One message of a transcript, as this file tracks it. */
type Row = {
	readonly key: number;
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	readonly entry: EntryRecord["id"];
	readonly message: HTMLElement;
	readonly clear: () => void;
};

/** The previews of every transcript on the page: one per message that carries uploads, made and unmade as it scrolls. */
function Media() {
	const [rows, setRows] = useState<readonly Row[]>([]);
	useEffect(() => {
		if (typeof IntersectionObserver === "undefined") return;
		// A draft's own bytes are short-lived: swept once a window, so a page left open holds no picture of its own, and
		// let go with the page.
		const sweep = window.setInterval(() => localMedia.prune(), LOCAL_MEDIA_MS);
		let sequence = 0;
		const tracked = new Map<HTMLElement, Row>();
		const visible = new Set<Row>();
		const view = new IntersectionObserver((entries) => {
			for (const item of entries) {
				const row = tracked.get(item.target as HTMLElement);
				if (row === undefined) continue;
				if (item.isIntersecting) visible.add(row);
				else visible.delete(row);
			}
			setRows([...visible]);
		});
		const queued = new Map<HTMLElement, () => void>();
		const remove = (row: Row) => {
			row.clear();
			view.unobserve(row.message);
			tracked.delete(row.message);
			if (visible.delete(row)) setRows([...visible]);
		};
		const add = (chip: HTMLButtonElement) => {
			const message = chip.closest<HTMLElement>("[data-transcript-user]");
			if (message === null || !eligible(chip)) return;
			const frame = message.closest<HTMLElement>("[data-coding-session],[data-transcript-session]");
			const session = frame?.dataset.codingSession ?? frame?.dataset.transcriptSession;
			const conversation = message.closest<HTMLElement>("[data-transcript]")?.dataset.transcript;
			const key = message.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
			const match = /^(?:e|q):([1-9]\d{0,19})$/.exec(key ?? "");
			const id = Number(match?.[1]);
			const prior = tracked.get(message);
			if (prior !== undefined) {
				if (prior.entry === id) return;
				remove(prior);
			}
			if (
				message.hasAttribute("data-pending") ||
				session === undefined ||
				conversation === undefined ||
				!/^[1-9]\d{0,19}$/.test(conversation) ||
				!Number.isSafeInteger(id)
			) {
				// A send not landed yet has no entry to read its files from: only its words are shown, in the tray.
				if (!queued.has(message)) queued.set(message, strip(message, session as SessionId | undefined));
				return;
			}
			const clearQueued = queued.get(message);
			if (clearQueued !== undefined) {
				clearQueued();
				queued.delete(message);
			}
			const row: Row = {
				key: ++sequence,
				session: session as SessionId,
				conversation: conversation as ConversationKey,
				entry: id as EntryRecord["id"],
				message,
				clear: strip(message, session as SessionId),
			};
			tracked.set(message, row);
			view.observe(message);
		};
		const scan = (root: Element) => {
			if (root.matches(LOOK)) add(root as HTMLButtonElement);
			if (root.childElementCount > 0) {
				for (const chip of root.querySelectorAll(LOOK)) add(chip as HTMLButtonElement);
			}
		};
		const changes = new MutationObserver((records) => {
			let removed = false;
			for (const record of records) {
				if (record.type === "attributes") {
					if (!(record.target instanceof Element)) continue;
					// A message the server committed in place: its row key and pending flag change without a mount.
					if (record.attributeName !== "data-pending" || !record.target.hasAttribute("data-pending")) {
						scan(record.target);
					}
					continue;
				}
				for (const node of record.addedNodes) if (node instanceof Element) scan(node);
				if (!removed && (tracked.size > 0 || queued.size > 0)) {
					for (const node of record.removedNodes) if (node instanceof Element) removed = true;
				}
			}
			if (!removed) return;
			for (const row of [...tracked.values()]) if (!row.message.isConnected) remove(row);
			for (const [message, clear] of queued) {
				if (message.isConnected) continue;
				clear();
				queued.delete(message);
			}
		});
		scan(document.body);
		changes.observe(document.body, {
			subtree: true,
			childList: true,
			attributeFilter: ["data-pending", "data-row-key"],
		});
		return () => {
			changes.disconnect();
			view.disconnect();
			// Nothing is asked of React on the way out: every tray and every player goes, and the page is Pi's again.
			for (const row of tracked.values()) {
				row.clear();
				view.unobserve(row.message);
			}
			tracked.clear();
			visible.clear();
			for (const clear of queued.values()) clear();
			queued.clear();
			window.clearInterval(sweep);
			localMedia.clear();
		};
	}, []);
	return rows.map((row) => <Previews key={row.key} row={row} />);
}

/** Whether a chip is one of a message's uploads: a file chip, not one Pi couldn't read, and no quoted answer's. */
function eligible(chip: HTMLButtonElement): boolean {
	return (
		chip.closest("[data-transcript-quoted]") === null &&
		chip.querySelector("[data-mention-unavailable]") === null &&
		chip.querySelector('[data-file-chip="place"]') !== null
	);
}

/** Every upload chip of `message`, in order. */
function chips(message: HTMLElement): HTMLButtonElement[] {
	return [...message.querySelectorAll<HTMLButtonElement>(LOOK)].filter(eligible);
}

/**
 * Keeps Pi's mention and its viewer, and puts the message's files above its words as a tray of thumbnails: each chip
 * says `@upload 2` where it stands (so the words still read), and the tray's button is what draws the file. Answers the
 * undo.
 */
function strip(message: HTMLElement, session: SessionId | undefined): () => void {
	const items = chips(message);
	const tray = document.createElement("div");
	tray.dataset.swAttachments = "sent";
	// Above the words, and outside the box Pi cuts them off in: `Message.Text` clamps itself to twelve lines, so a tray
	// inside it would spend that budget and hide the end of a long message. The paragraph's box is the text's own
	// `body`; the element above it is the text, and the element above that one the bubble the tray belongs in. A message
	// drawn otherwise keeps its tray at its own top, where it is at least in sight.
	const body = items[0]?.closest("p")?.parentElement ?? null;
	const text = body?.parentElement ?? null;
	const bubble = text?.parentElement ?? null;
	if (text !== null && bubble !== null && bubble !== message && message.contains(bubble)) text.before(tray);
	else message.prepend(tray);
	const paints: Array<() => void> = [];
	items.forEach((chip, i) => {
		const button = document.createElement("button");
		button.type = "button";
		const name =
			chip.querySelector('[data-file-chip="name"]')?.textContent?.trim() || fileName(chip.textContent ?? "");
		// A mention says which attachment it is only where its thumbnail stands: a file is never hidden without one.
		if (tray.isConnected) chip.dataset.swAttached = `@upload ${i + 1}`;
		button.dataset.name = name;
		button.dataset.number = String(i + 1);
		button.ariaLabel = mediaKind(name) === "video" ? `Play ${name}` : `View ${name}`;
		button.addEventListener("click", () => chip.click());
		targets.set(chip, button);
		const local = session === undefined ? undefined : localMedia.take(session, name);
		if (local !== undefined) paints.push(paint(button, local, TEXTS));
		tray.append(button);
	});
	return () => {
		for (const stop of paints) stop();
		for (const chip of items) {
			targets.delete(chip);
			delete chip.dataset.swAttached;
		}
		tray.remove();
	};
}

/** A message's uploads, as the entry it says them in: the same chip, the same file, in the same order. */
function uploadsOf(row: Row, entry: EntryRecord | undefined): Upload[] {
	if (entry === undefined || entry.id !== row.entry) return [];
	if (conversationKey(entry.conversationId) !== row.conversation) return [];
	const mentions = ChatEntry.is(entry) ? entry.data.mentions : inputMentions(entry);
	const files = (mentions ?? []).filter((mention) => mention.type === FILE);
	const buttons = [...row.message.querySelectorAll(`[data-mention-type="${FILE}"]`)];
	if (files.length !== buttons.length) return [];
	const found: Upload[] = [];
	for (const chip of chips(row.message)) {
		const mention = files[buttons.findIndex((button) => chip.contains(button))];
		const subject = mention?.subject as { machine?: MachineId; path?: string } | undefined;
		if (subject === undefined || typeof subject.machine !== "string" || typeof subject.path !== "string") continue;
		if (chip.querySelector('[data-file-chip="said"]')?.textContent !== `@${mention?.label}`) continue;
		if (pathParts(subject.path) === undefined) continue;
		if (!isUploadPath(subject.path, row.session)) continue;
		found.push({ chip, path: subject.path, machine: subject.machine });
	}
	return found;
}

/** One message's previews: its entry read for the files its chips name, once it is in sight. */
function Previews({ row }: { readonly row: Row }) {
	const { session, conversation, entry } = row;
	const hold = useHeld(AgentConversation, { session, conversation }, NONE);
	const read = hold.kind === "ready" ? hold.held.can.read : undefined;
	const { overlap } = useAction(read);
	const [items, setItems] = useState<{ readonly reader: typeof read; readonly files: readonly Upload[] }>();
	useEffect(() => {
		if (read === undefined) return;
		const abort = new AbortController();
		// A row the list is restoring or scrolling past asks nothing: its page is read once it stands.
		const timer = window.setTimeout(() => {
			void overlap(async (ctx) => {
				const page = await read.entries(
					{ minEntry: entry, maxEntry: entry, limit: 1 },
					withAbortSignal(abort.signal, ctx),
				);
				return uploadsOf(row, page.items[0] as EntryRecord | undefined);
			}).then((result) => {
				if (abort.signal.aborted) return;
				setItems({ reader: read, files: result.kind === "done" ? result.value : [] });
			});
		}, 160);
		return () => {
			clearTimeout(timer);
			abort.abort();
		};
	}, [row, entry, read, overlap]);
	if (read === undefined || items?.reader !== read) return null;
	return items.files.slice(0, 4).map((file) => <Preview key={file.path} session={session} file={file} />);
}

/** No followed members: the entry is read once for its files, then no more. */
const NONE = [] as const;

/** `response`'s bytes, as a picture, bounded: a tunneled answer may carry no length, so the bytes read are counted. */
async function boundedImage(response: Response): Promise<Blob | undefined> {
	const type = response.headers.get("Content-Type")?.split(";")[0]?.trim();
	if (!response.ok || response.body === null || type === undefined || !TYPES.test(type)) {
		await response.body?.cancel();
		return undefined;
	}
	const length = Number(response.headers.get("Content-Length"));
	if (Number.isFinite(length) && length > MAX_BYTES) {
		await response.body.cancel();
		return undefined;
	}
	const reader = response.body.getReader();
	const chunks: BlobPart[] = [];
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return size === 0 ? undefined : new Blob(chunks, { type });
		size += value.byteLength;
		if (size > MAX_BYTES) {
			await reader.cancel();
			return undefined;
		}
		chunks.push(value);
	}
}

/** One file of a message: its bytes through Files, its address for a movie (the player reads ranges itself). */
export function Preview({ session, file }: { readonly session: SessionId; readonly file: Upload }) {
	const hold = useHeld(Files, { workspace: session, machine: file.machine }, NONE);
	const files = hold.kind === "ready" ? hold.held.plain : undefined;
	const { overlap } = useAction(hold.kind === "ready" ? hold.held : undefined);
	useEffect(() => {
		const { chip, path } = file;
		if (files === undefined) return;
		const abort = new AbortController();
		const { signal } = abort;
		let clear: (() => void) | undefined;
		void overlap(async (ctx) => {
			const movie = mediaKind(path) === "video";
			const { url } = await files.download({ path, lasts: movie ? "hour" : "once" }, withAbortSignal(signal, ctx));
			const target = targets.get(chip) ?? chip;
			if (signal.aborted || !target.isConnected) return;
			if (new URL(url, location.href).origin !== location.origin) return;
			if (movie) {
				clear = paint(target, url, TEXTS);
				return;
			}
			const response = await fetch(url, { signal, mode: "same-origin", redirect: "error", cache: "no-store" });
			const blob = await boundedImage(response);
			if (blob === undefined || signal.aborted || !target.isConnected) return;
			clear = paint(target, blob, TEXTS);
		});
		return () => {
			abort.abort();
			clear?.();
		};
	}, [file, files, overlap]);
	return null;
}
