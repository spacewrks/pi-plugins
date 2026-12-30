// The plugin on the page: how messages are sent while Pi works (send.tsx), and what goes on in the background, above the
// composer (jobs-bar.tsx, in the dock's slot: dock.tsx), in the transcript where it started (job-entry.tsx) and in a
// panel beside it (job-panel.tsx).

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Components, command, componentOf } from "@earendil-works/pi-roam/v1/web";
import {
	composerPart,
	entryRenderer,
	SessionParts,
	sidePart,
	TranscriptDock,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { JobEnded, JobMoved, JobStopped } from "./contract.ts";
import { Dock } from "./dock.tsx";
import { JobEndedLine, JobEntry } from "./job-entry.tsx";
import { BackgroundIcon } from "./job-look.tsx";
import { JobPane, JobPanel, jobRoute } from "./job-panel.tsx";
import { messages } from "./messages.ts";
import { interruptPlugin } from "./plugin.ts";
import { SendControls, SendInterrupt } from "./send.tsx";

export default defineFacet((_host, self) => {
	composerPart(self, { slot: "controls", part: interruptPlugin.id("send"), component: SendControls });
	command(self, SendInterrupt);
	self.contribute(Components, [componentOf(TranscriptDock, Dock, { replaces: true })]);
	entryRenderer(self, JobMoved, JobEntry);
	entryRenderer(self, JobEnded, JobEndedLine);
	// The job's own line says that a person stopped it.
	entryRenderer(self, JobStopped, () => null);
	self.contribute(SessionParts, [
		sidePart({
			token: JobPane,
			title: messages.message("background"),
			icon: BackgroundIcon,
			component: JobPanel,
			route: jobRoute,
			opens: "open",
		}),
	]);
	self.contribute(Translations, messages.translations);
});
