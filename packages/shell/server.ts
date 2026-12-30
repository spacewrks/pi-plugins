// Registers the mark a chat left unread is kept by.

import { defineFacet } from "@earendil-works/pi-roam/v1";
import { serveMarks } from "@earendil-works/pi-roam/v1/server";
import { LeftUnread } from "./own.ts";

export default defineFacet((host) => {
	serveMarks(host, [LeftUnread]);
});
