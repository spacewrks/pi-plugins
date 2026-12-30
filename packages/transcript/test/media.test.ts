// What a file mention is to look at, how a message names an attachment without uploading it twice, and the few bytes a
// draft's own file is kept by.

import assert from "node:assert/strict";
import { it } from "node:test";
import {
	fileName,
	isUploadPath,
	LOCAL_MEDIA_MAX,
	LOCAL_MEDIA_MS,
	LocalMedia,
	mediaKind,
	uploadNumber,
	uploadRef,
	uploadReference,
} from "../media.ts";

it("tells a picture, a movie and neither apart by the name a path ends in", () => {
	for (const path of [
		"/a/garden.png",
		"/a/garden.JPG",
		"/a/garden.jpeg",
		"/a/garden.webp",
		"/a/garden.gif",
		"/a/x.avif",
	]) {
		assert.equal(mediaKind(path), "image", path);
	}
	for (const path of ["/a/take.mov", "/a/take.mp4", "/a/take.M4V", "/a/take.webm", "/a/take.ogv"]) {
		assert.equal(mediaKind(path), "video", path);
	}
	for (const path of ["/a/notes.md", "/a/garden.png.txt", "/a/archive.zip", "", "/a/png"]) {
		assert.equal(mediaKind(path), undefined, path);
	}
});

it("names the last part of a path, on either system", () => {
	assert.equal(fileName("/home/me/Pi/uploads/s1/8f3a-garden.png"), "8f3a-garden.png");
	assert.equal(fileName("C:\\Users\\me\\Pi\\uploads\\s1\\8f3a-garden.png"), "8f3a-garden.png");
	assert.equal(fileName("/home/me/notes/"), "notes");
	assert.equal(fileName("garden.png"), "garden.png");
});

it("names an attachment by its place in the composer, from one", () => {
	assert.equal(uploadNumber(0), 1);
	assert.equal(uploadRef(0), "@upload 1");
	assert.equal(uploadRef(2), "@upload 3");
	// A completion's insert is quoted and spaced, so picking it neither reopens the @ menu nor runs into the next word.
	assert.equal(uploadReference(1), "`@upload 2` ");
	assert.equal(uploadReference(1).startsWith("`"), true);
	assert.ok(uploadReference(1).endsWith(" "));
});

it("knows a file the composer uploaded from one merely mentioned", () => {
	const session = "01a2c6ff-840e-7266-97be-e2d276ecb4c8";
	assert.equal(isUploadPath(`/home/me/Pi/uploads/${session}/8f3a-garden.png`, session), true);
	assert.equal(isUploadPath(`/home/me/pi/uploads/${session}/8f3a-take.mp4`, session), true);
	// Another session's upload is not this composer's, and neither is a folder or a file in no uploads folder.
	assert.equal(isUploadPath("/home/me/Pi/uploads/another/8f3a-garden.png", session), false);
	assert.equal(isUploadPath(`/home/me/Pi/uploads/${session}/notes.md`, session), false);
	assert.equal(isUploadPath(`/home/me/Pi/uploads/${session}`, session), false);
	assert.equal(isUploadPath(`/home/me/Pi/uploads/${session}/deeper/8f3a-garden.png`, session), false);
});

it("keeps a draft file's bytes for a short while, and only pictures of it", () => {
	const kept = new LocalMedia();
	const picture = new Blob(["bytes"], { type: "image/png" });
	kept.remember("s1", "garden.png", picture, 1_000);
	assert.equal(kept.take("s1", "garden.png", 1_000), picture);
	// Past the window it kept, a file's bytes are gone.
	assert.equal(kept.take("s1", "garden.png", 1_000 + LOCAL_MEDIA_MS), undefined);
	assert.equal(kept.size, 0);

	// A movie's bytes are read where it landed, never kept by the page.
	kept.remember("s1", "take.mp4", new Blob(["bytes"]), 1_000);
	kept.remember("s1", "notes.md", new Blob(["bytes"]), 1_000);
	assert.equal(kept.size, 0);
	// The page's own forgetting and clearing.
	kept.remember("s1", "garden.png", picture, 1_000);
	kept.forget("s1", "garden.png");
	assert.equal(kept.size, 0);
	kept.remember("s1", "garden.png", picture, 1_000);
	kept.clear();
	assert.equal(kept.size, 0);
});

it("drops what outlived the window as the next file is attached", () => {
	const kept = new LocalMedia();
	const picture = () => new Blob(["bytes"], { type: "image/png" });
	kept.remember("s1", "old.png", picture(), 1_000);
	assert.equal(kept.size, 1);
	// One window later, attaching another file sweeps the one that outlived it: a page left open holds no picture of its
	// own, even when nothing ever asks for them again.
	kept.remember("s1", "new.png", picture(), 1_000 + LOCAL_MEDIA_MS);
	assert.equal(kept.size, 1);
	assert.equal(kept.take("s1", "old.png", 1_000 + LOCAL_MEDIA_MS), undefined);
	assert.ok(kept.take("s1", "new.png", 1_000 + LOCAL_MEDIA_MS) !== undefined);
});

it("keeps at most a boxful of draft files, the oldest going first", () => {
	const kept = new LocalMedia();
	const picture = () => new Blob(["bytes"], { type: "image/png" });
	for (let i = 0; i <= LOCAL_MEDIA_MAX; i++) kept.remember("s1", `picture-${i}.png`, picture(), 1_000);
	assert.equal(kept.size, LOCAL_MEDIA_MAX);
	// The first one went; the newest are the ones a person still sees.
	assert.equal(kept.take("s1", "picture-0.png", 1_000), undefined);
	assert.ok(kept.take("s1", `picture-${LOCAL_MEDIA_MAX}.png`, 1_000) !== undefined);
	// Pruning drops what outlived the window and answers what is left.
	assert.equal(kept.prune(1_000 + LOCAL_MEDIA_MS), 0);
});
