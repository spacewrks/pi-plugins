// The composer's attachments: a tray of thumbnails over the field for the files a person attached, and `@upload 2`
// as the way a message refers to one.
//
// The tray is a part of the composer's `controls` slot, which other plugins share (spacewrks.interrupt's send-mode
// picker and its interrupt button are the same slot's): this part adds no control there. It draws one hidden marker so
// it can find the composer's field, and it portals the tray into the field itself, where nothing else of the slot is.
// The composer's submission, its keys and every other part of the row are left exactly as they are.

import { Composer } from "@earendil-works/elanor-react";
import { type FacetSelf, pathParts, type SessionId } from "@earendil-works/pi-roam/v1";
import type { MachineId } from "@earendil-works/pi-roam/v1/environments";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import {
	type ComposerButtonProps,
	composerPart,
	type TextSourceProps,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { localMedia, mediaKind, uploadRef, uploadReference } from "./media.ts";
import { type MediaTexts, Preview, paint } from "./media.tsx";
import { messages } from "./messages.ts";
import { transcriptPlugin } from "./plugin.ts";

/**
 * The tray beside the composer, and the completion of the references it names. The plugin's words are contributed once,
 * by the facet (web.tsx): a registry takes one contribution per plugin.
 */
export function attachments(self: FacetSelf): void {
	composerPart(self, { slot: "controls", part: transcriptPlugin.id("attachments"), component: Tray });
	composerPart(self, {
		slot: "suggestions",
		part: transcriptPlugin.id("upload-names"),
		trigger: { character: "@", spaces: 2 },
		completes: { kind: "text", title: messages.message("attachments"), source: Names },
	});
}

/** A chip of the composer's value, as far as attachments read it: a file on its way, or the mention it became. */
type Part = {
	readonly id: string;
	readonly label: string;
	readonly kind?: string;
	readonly type?: string;
	readonly subject?: { readonly machine?: MachineId; readonly path?: string };
};

/** Whether `part` is one of the composer's files: still uploading, or landed in the place's uploads folder. */
function isFile(part: Part): boolean {
	if (part.kind === "upload") return true;
	const path = part.type === "pi.files.file" ? part.subject?.path : undefined;
	if (path === undefined) return false;
	const names = pathParts(path)?.names;
	return names !== undefined && (names.at(-4) === "Pi" || names.at(-4) === "pi") && names.at(-3) === "uploads";
}

/** The composer's files, in order: the same array while none of them changed (a part renders only for its own). */
function useFiles(): readonly Part[] {
	return Composer.useValue<Part, readonly Part[]>(
		(value) => value.filter((segment): segment is Part => typeof segment !== "string" && isFile(segment)),
		(a, b) => a.length === b.length && a.every((part, i) => part === b[i]),
	);
}

/** The words that name the file at `index` (from 0), in this composer's order. */
function nameOf(files: readonly Part[], part: Part): string {
	return uploadRef(files.indexOf(part));
}

/** The completion's items: every file's reference, found by its number or its name. */
function Names({ report, query }: TextSourceProps) {
	const files = useFiles();
	useEffect(
		() =>
			report({
				query,
				done: true,
				items: files
					.filter((part) => `${nameOf(files, part)} ${part.label}`.toLowerCase().includes(query.toLowerCase()))
					.map((part) => ({
						key: part.id,
						label: nameOf(files, part),
						hint: part.label,
						score: 100,
						insert: uploadReference(files.indexOf(part)),
					})),
			}),
		[report, query, files],
	);
	return null;
}

/**
 * The tray: a thumbnail per file the composer holds, above its words. It draws into the composer's own field (portalled,
 * so the `controls` row is untouched), takes each file's bytes for its picture while they are still here, and puts a
 * file's reference in the message when its thumbnail is pressed.
 */
function Tray({ where }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const actions = Composer.useActions<Part>();
	const texts = useMemo<MediaTexts>(() => ({ close: t("closeVideo"), video: t("video"), image: t("image") }), [t]);
	const marker = useRef<HTMLSpanElement>(null);
	const [field, setField] = useState<HTMLElement | null>(null);
	const files = useFiles();
	const pending = useRef<File[]>([]);
	// The moment a batch of freshly attached files is the draft's: past it, the browser's Files are let go.
	const forget = useRef<number | undefined>(undefined);
	// Pi replaces an upload with a fresh mention of the same file: keep the thumbnail (and its decoded picture), not the
	// editor's short-lived chip id.
	const previous = useRef<{ readonly part: Part; readonly key: string }[]>([]);
	const slots = files.map((part, i) => {
		const existing = previous.current.find((slot) => slot.part.id === part.id);
		const old = previous.current[i];
		const landed =
			old !== undefined &&
			old.part.kind === "upload" &&
			part.kind !== "upload" &&
			old.part.label === part.label &&
			!files.some((each) => each.id === old.part.id) &&
			previous.current.length === files.length;
		return { part, key: existing?.key ?? (landed ? old.key : part.id) };
	});
	useLayoutEffect(() => {
		previous.current = slots;
	}, [slots]);
	useLayoutEffect(() => {
		const root = marker.current?.closest<HTMLElement>("[data-composer-field]");
		if (root === null || root === undefined) return;
		setField(root);
		const controller = new AbortController();
		const options = { capture: true, signal: controller.signal };
		// A new-session draft has no machine path yet: hold the browser's own File for the matching upload, and only
		// while the draft still has it.
		const capture = (event: Event) => {
			const input = event.target;
			const taken =
				event instanceof ClipboardEvent
					? event.clipboardData?.files
					: event instanceof DragEvent
						? event.dataTransfer?.files
						: input instanceof HTMLInputElement
							? input.files
							: null;
			if (taken === null || taken === undefined || taken.length === 0) return;
			const batch = [...taken];
			for (const file of batch) localMedia.remember(where.workspace as SessionId, file.name, file);
			pending.current = batch;
			window.clearTimeout(forget.current);
			forget.current = window.setTimeout(() => {
				if (pending.current === batch) pending.current = [];
			}, 1000);
		};
		for (const type of ["change", "paste"]) root.addEventListener(type, capture, options);
		(root.closest("[data-attach-drop]") ?? root).addEventListener("drop", capture, options);
		return () => {
			controller.abort();
			window.clearTimeout(forget.current);
			forget.current = undefined;
			pending.current = [];
		};
	}, [where.workspace]);
	/** Takes the file at `id` out of the draft, and the space it took with it. */
	const remove = (id: string) => {
		let start = 0;
		const value = actions.getValue();
		for (const [i, segment] of value.entries()) {
			if (typeof segment === "string" || segment.id !== id) {
				start += typeof segment === "string" ? segment.length : 1;
				continue;
			}
			// The chip, and the space after it where the space before it doesn't end the words.
			const next = value[i + 1];
			const space =
				typeof next === "string" && next.startsWith(" ") && (start === 0 || String(value[i - 1]).endsWith(" "));
			actions.insert("", { at: { start, end: start + 1 + Number(space) } });
			actions.focus({ at: "caret" });
			return;
		}
	};
	return (
		<>
			{/* Only a place in the field's tree: the tray itself is portalled, so the controls' row is untouched. */}
			<span hidden ref={marker} />
			{field !== null &&
				files.length > 0 &&
				createPortal(
					<div data-sw-attachments="draft">
						{slots.map(({ part, key }) => (
							<Photo
								key={key}
								label={nameOf(files, part)}
								part={part}
								session={where.workspace as SessionId}
								field={field}
								view={t("viewFile", part.label)}
								play={t("playFile", part.label)}
								removeLabel={t("removeFile", part.label)}
								texts={texts}
								take={() => {
									const index = pending.current.findIndex((file) => file.name === part.label);
									if (index < 0) return undefined;
									const [file] = pending.current.splice(index, 1);
									return file;
								}}
								remove={() => remove(part.id)}
								mention={() => {
									actions.insert(uploadReference(files.indexOf(part)), { space: true });
									actions.focus({ at: "caret" });
								}}
							/>
						))}
					</div>,
					field,
				)}
		</>
	);
}

/** One file of the tray: its picture (or its name), the press that mentions it, and the button that removes it. */
function Photo({
	label,
	part,
	field,
	session,
	texts,
	view,
	play,
	removeLabel,
	take,
	remove,
	mention,
}: {
	readonly label: string;
	readonly part: Part;
	readonly field: HTMLElement;
	readonly session: SessionId;
	readonly texts: MediaTexts;
	readonly view: string;
	readonly play: string;
	readonly removeLabel: string;
	readonly take: () => File | undefined;
	readonly remove: () => void;
	readonly mention: () => void;
}) {
	const [button, setButton] = useState<HTMLButtonElement | null>(null);
	const [local, setLocal] = useState<File>();
	const { path, machine } = part.subject ?? {};
	useLayoutEffect(() => {
		// A movie is read where it landed: only a picture needs the bytes the browser still holds.
		if (part.kind !== "upload" || local !== undefined || mediaKind(part.label) !== "image") return;
		const file = take();
		if (file === undefined) return;
		localMedia.remember(session, part.label, file);
		setLocal(file);
	}, [part, local, session, take]);
	useLayoutEffect(() => {
		if (button === null || local === undefined) return;
		return paint(button, local, texts);
	}, [button, local, texts]);
	// The chip in the words says the reference too, so a message reads the same before and after its upload lands.
	useLayoutEffect(() => {
		if (button === null) return;
		const origin = field.querySelector<HTMLElement>(`[data-message] [data-chip-id="${CSS.escape(part.id)}"]`);
		if (origin === null) return;
		const sync = () => {
			if (origin.querySelector('[data-upload="failed"],[data-mention-unavailable]') !== null) {
				delete origin.dataset.swAttached;
				return;
			}
			origin.dataset.swAttached = label;
		};
		const observer = new MutationObserver(sync);
		observer.observe(origin, {
			subtree: true,
			childList: true,
			attributeFilter: ["data-upload", "data-mention-unavailable"],
		});
		sync();
		return () => {
			observer.disconnect();
			delete origin.dataset.swAttached;
		};
	}, [button, field, part, label]);
	return (
		<div data-sw-photo="" data-number={label.slice(8)}>
			<button
				type="button"
				ref={setButton}
				data-name={part.label}
				aria-label={mediaKind(part.label) === "video" ? play : view}
				onClick={(event) => {
					if (!event.defaultPrevented) mention();
				}}
			/>
			<button type="button" aria-label={removeLabel} onClick={remove}>
				×
			</button>
			{local === undefined && button !== null && machine !== undefined && path !== undefined && mediaKind(path) ? (
				<Preview session={session} file={{ chip: button, path, machine }} />
			) : null}
		</div>
	);
}
