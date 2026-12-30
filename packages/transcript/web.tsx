// The plugin on the page: the files a message carries, seen (media.tsx), the attachments of a draft (attachments.tsx),
// the thought of a run while it thinks (thought-preview.tsx), and the transcript's polish — folded runs, the working
// mark, agents' marks and folded messages, the copy-link word and link previews — for the page's whole life (Polish).
//
// Every rule of the sheet is this plugin's own (`data-sw-*`, `--sw-transcript-*`) and reads Pi's semantic tokens first,
// so it looks native beside a theme plugin (spacewrks.shell, tk.maui) and without one. Every watcher answers a stop,
// and the page calls all of them: no observer, listener, timer, portal or attribute outlives it.

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { pageHold, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useEffect } from "react";
import { watchActivity } from "./activity.ts";
import { attachments } from "./attachments.tsx";
import { watchCopyLinkToast } from "./copy-toast.ts";
import { watchLinkPreview } from "./link-preview.ts";
import { media } from "./media.tsx";
import { messages } from "./messages.ts";
import { groupRuns, type RunTexts } from "./runs.ts";
import { watchThinking } from "./thinking.ts";
import { thoughtPreview } from "./thought-preview.tsx";
import "./activity.module.css";
import "./copy-toast.module.css";
import "./link-preview.module.css";
import "./media.module.css";
import "./runs.module.css";
import "./thinking.module.css";
import "./thought.module.css";

export default defineFacet((_host, self) => {
	media(self);
	attachments(self);
	thoughtPreview(self);
	self.contribute(Translations, messages.translations);
	pageHold(self, Polish);
});

/** The transcript's polish, for as long as the page is: each watcher is stopped when it goes. */
function Polish() {
	const { t } = useMessages(messages);
	useEffect(() => {
		const runs: RunTexts = {
			summary: (count, steps) => t("summary", t("runs", count), steps === 0 ? "" : t("steps", steps)),
			run: (run, time) => t("runTime", run, time),
			open: (run, time) => t("openRun", run, time),
		};
		const stops = [
			groupRuns(runs),
			watchThinking(),
			watchActivity({ messageFrom: (name) => t("messageFrom", name), agent: t("agent") }),
			watchCopyLinkToast(() => t("linkCopied")),
			watchLinkPreview({ preview: t("linkPreview"), copy: t("copyLink"), copied: t("copied") }),
		];
		return () => {
			for (const stop of stops.reverse()) stop();
		};
	}, [t]);
	return null;
}
