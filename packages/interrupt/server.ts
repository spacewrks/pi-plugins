// Registers the send mode, a preference each person has.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { SendModePreference } from "./contract.ts";

export default defineFacet((_host, self) => {
	self.contribute(Preferences, [SendModePreference]);
});
