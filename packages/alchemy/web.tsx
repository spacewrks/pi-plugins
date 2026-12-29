// The connection on the page: its Settings part and its texts.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, thingPage } from "@earendil-works/pi-roam/v1/web";
import { ConnectionSettings, SETTINGS_READ } from "./connection-settings.tsx";
import { ConnectionKind } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, ConnectionKind, {
		title: messages.message("kindTitle"),
		icon: BuildIcon,
		configuration: true,
		views: [],
		settings: { component: ConnectionSettings, read: SETTINGS_READ },
	});
	self.contribute(Translations, messages.translations);
});
