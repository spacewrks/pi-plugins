// The plugin's texts people read.

import { transcriptPlugin } from "./plugin.ts";

/** `n` of `one`, in the plural when it is not 1. */
const count = (n: number, one: string): string => (n === 1 ? `1 ${one}` : `${n} ${one}s`);

export const messages = transcriptPlugin.messages({
	en: {
		attachments: "Attachments",
		viewFile: (name: string) => `View ${name}`,
		playFile: (name: string) => `Play ${name}`,
		mentionFile: (name: string) => `Mention ${name}`,
		removeFile: (name: string) => `Remove ${name}`,
		closeVideo: "Close video",
		video: "Video",
		image: "Image",

		runs: (n: number) => count(n, "run"),
		steps: (n: number) => count(n, "step"),
		summary: (runs: string, steps: string) => (steps === "" ? runs : `${runs} · ${steps}`),
		runTime: (run: number, time: string) => `Run ${run}: ${time}`,
		openRun: (run: number, time: string) => `Show the steps of run ${run} (${time})`,

		messageFrom: (name: string) => `Message from ${name}`,
		agent: "agent",

		linkCopied: "Link copied",
		linkPreview: "Link preview",
		copyLink: "Copy link",
		copied: "Copied",
	},
});
