// The transcript's dock (`TranscriptDock`) with a row of ours right above the composer: Pi Roam has no slot there, so
// this stands in for its dock, the same but for the row. Its look follows `dock.module.css` of Pi Roam's transcript
// plugin. The row's content comes from the composer's part (send.tsx), which knows the session: the dock doesn't.

import { TranscriptColumn, type TranscriptDockProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { createContext, useState } from "react";
import styles from "./interrupt.module.css";

/** The row's element above the composer around a component; `null` outside a dock, and before it is there. */
export const DockRow = createContext<HTMLElement | null>(null);

export function Dock({ children }: TranscriptDockProps) {
	const [row, setRow] = useState<HTMLElement | null>(null);
	return (
		<TranscriptColumn>
			<div className={styles.dock} data-main-foot="">
				<div className={styles.dockRow} ref={setRow} />
				<DockRow value={row}>{children}</DockRow>
			</div>
		</TranscriptColumn>
	);
}
