// The connection on the page: its Settings part, approval request form and its texts.
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { BuildIcon, requestForm, thingPage } from "@earendil-works/pi-roam/v1/web";
import { ConnectionSettings, SETTINGS_READ } from "./connection-settings.tsx";
import { AlchemyApproval, ConnectionKind } from "./contract.ts";
import { messages } from "./messages.ts";

export default defineFacet((_host, self) => {
	thingPage(self, ConnectionKind, {
		title: messages.message("kindTitle"),
		icon: BuildIcon,
		configuration: true,
		views: [],
		settings: { component: ConnectionSettings, read: SETTINGS_READ },
	});
	requestForm(self, AlchemyApproval);
	self.contribute(Translations, messages.translations);
});
