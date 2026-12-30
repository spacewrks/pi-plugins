// What a file mention looks like in a transcript (an image, a video, neither), the words the composer names an
// attachment by, and the bytes of a draft's own file this page keeps until its upload lands as a mention.

/** Where a file mention can show itself: a picture, or a movie with a player of its own. */
export type MediaKind = "image" | "video";

const IMAGE = /\.(?:png|jpe?g|webp|gif|avif)$/i;
const VIDEO = /\.(?:mov|mp4|m4v|webm|ogv)$/i;

/** What `path` is to look at, by the name it ends in. */
export function mediaKind(path: string): MediaKind | undefined {
	if (IMAGE.test(path)) return "image";
	if (VIDEO.test(path)) return "video";
	return undefined;
}

/** The last name in `path`, by either system's separators. */
export function fileName(path: string): string {
	const names = path.split(/[\\/]/).filter((name) => name !== "");
	return names.at(-1) ?? path;
}

/** How many files the composer has, from 1, as `@upload` names them: `index` is a place among them, from 0. */
export function uploadNumber(index: number): number {
	return index + 1;
}

/** How a message names the attachment at `index` (from 0): `@upload 2`. The attachment itself already carries the
 * file, so the words are a reference to it and never a second upload of the same bytes. */
export function uploadRef(index: number): string {
	return `@upload ${uploadNumber(index)}`;
}

/** `uploadRef` as the completion inserts it: quoted, so picking a name doesn't reopen the `@` menu on its own words,
 * and spaced, so the next word stands apart. */
export function uploadReference(index: number): string {
	return `\`${uploadRef(index)}\` `;
}

/**
 * Whether `path` is a file the composer of `session` uploaded: a file right in `<uploads>/<session>` (`Files.attach`
 * lands one there, under a random prefix), never the folder itself and nothing deeper in it.
 */
export function isUploadPath(path: string, session: string): boolean {
	const names = path.split(/[\\/]/).filter((name) => name !== "");
	return names.length >= 3 && names.at(-3) === "uploads" && names.at(-2) === session && mediaKind(path) !== undefined;
}

/** The most draft files this page keeps the bytes of: a thumbnail needs one only for a moment. */
export const LOCAL_MEDIA_MAX = 24;

/** How long a draft file's bytes are kept, in ms: an upload lands well within it. */
export const LOCAL_MEDIA_MS = 120_000;

/**
 * A few bytes of the files a person attached but whose upload has not landed as a mention yet: a new-session draft has
 * no machine path, so its thumbnail comes from the `File` the browser still holds. Bounded (the oldest goes first)
 * and short-lived, so a page that stays open a day holds no pictures of its own: every `remember` drops what outlived
 * `LOCAL_MEDIA_MS`, every `take` refuses it, and the page sweeps whatever it kept with `prune` (`media.tsx`).
 */
export class LocalMedia {
	readonly #kept = new Map<string, { readonly blob: Blob; readonly at: number }>();

	/** Keeps `blob` as the bytes of `name` in `session` for a short while; only pictures (a movie is read where it
	 * landed). */
	remember(session: string, name: string, blob: Blob, now: number = Date.now()): void {
		if (name === "" || mediaKind(name) !== "image") return;
		// Nothing kept past the window outlives the next file a person attaches.
		this.prune(now);
		const key = `${session}/${name}`;
		this.#kept.delete(key);
		this.#kept.set(key, { blob, at: now });
		while (this.#kept.size > LOCAL_MEDIA_MAX) {
			const oldest = this.#kept.keys().next().value;
			if (oldest === undefined) break;
			this.#kept.delete(oldest);
		}
	}

	/** `name`'s bytes in `session`, while they are still kept. */
	take(session: string, name: string, now: number = Date.now()): Blob | undefined {
		const key = `${session}/${name}`;
		const kept = this.#kept.get(key);
		if (kept === undefined) return undefined;
		if (now - kept.at >= LOCAL_MEDIA_MS) {
			this.#kept.delete(key);
			return undefined;
		}
		return kept.blob;
	}

	/** How many files are kept now; the ones that outlived their window go at the next `prune` or `take`. */
	get size(): number {
		return this.#kept.size;
	}

	forget(session: string, name: string): void {
		this.#kept.delete(`${session}/${name}`);
	}

	clear(): void {
		this.#kept.clear();
	}

	/** Drops the bytes kept at or before `now - LOCAL_MEDIA_MS`; answers how many are still kept. */
	prune(now: number = Date.now()): number {
		for (const [key, kept] of this.#kept) if (now - kept.at >= LOCAL_MEDIA_MS) this.#kept.delete(key);
		return this.#kept.size;
	}
}

/** The page's own kept draft files. */
export const localMedia = new LocalMedia();
