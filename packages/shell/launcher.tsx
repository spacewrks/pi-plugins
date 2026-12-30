// The launcher: "Apps", a view of a session's side area. A quiet list of what can open there: the bundle's apps, then
// every other view Coding's "+" menu offers, read from the same registry. A press on a row opens that view where the
// launcher was, and the launcher closes. Each row's pin keeps the app's button in the title bar (bar.tsx).

import { Button, IconButton, Tooltip } from "@earendil-works/elanor-react";
import { useMessages, useNarrowViewport } from "@earendil-works/pi-roam/v1/web";
import { useSessionTabs } from "@earendil-works/pi-roam/v1/web/coding";
import type { SideCommandsProps, SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useEffectEvent } from "react";
import styles from "./apps.module.css";
import { PinIcon } from "./apps-icons.tsx";
import { type AppRow, areas, openApp, PhoneLink, togglePin, usePins, useRows } from "./area.tsx";
import { messages } from "./messages.ts";
import { useOpened } from "./unread.tsx";

/** The pane (see the file's head). */
export function Launcher(_props: SidePartProps<undefined>) {
	const tabs = useSessionTabs();
	const { apps, views } = useRows();
	const pins = usePins();
	const narrow = useNarrowViewport();
	const { t } = useMessages(messages);
	const open = (part: string) => {
		if (tabs !== undefined) openApp(tabs, part, narrow);
	};
	return (
		<div className={styles.launcher} data-shell-apps="">
			<PhoneLink />
			<div className={styles.list}>
				<Group onOpen={open} pins={pins} rows={apps} title={t("apps")} />
				<Group onOpen={open} pins={pins} rows={views} title={t("views")} />
				<p className={styles.hint}>{t("pinHint")}</p>
			</div>
		</div>
	);
}

function Group({
	title,
	rows,
	pins,
	onOpen,
}: {
	readonly title: string;
	readonly rows: readonly AppRow[];
	readonly pins: readonly string[];
	readonly onOpen: (part: string) => void;
}) {
	const { t } = useMessages(messages);
	if (rows.length === 0) return null;
	return (
		<section aria-label={title} className={styles.group}>
			<h2 className={styles.label}>{title}</h2>
			{rows.map(({ part, title: name, icon: Icon }) => {
				const pinned = pins.includes(part);
				const label = pinned ? t("unpin", name) : t("pin", name);
				return (
					<div className={styles.row} data-shell-app={part} key={part}>
						<Button
							className={styles.open}
							density="compact"
							hierarchy="tertiary"
							iconStart={
								<span className={styles.tile}>
									<Icon />
								</span>
							}
							onClick={() => onOpen(part)}
						>
							{name}
						</Button>
						<Tooltip.Root>
							<Tooltip.Trigger
								render={
									<IconButton
										aria-label={label}
										aria-pressed={pinned}
										className={styles.pin}
										data-shell-pin={part}
										density="compact"
										hierarchy="tertiary"
										onClick={() => togglePin(part)}
									/>
								}
							>
								<PinIcon />
							</Tooltip.Trigger>
							<Tooltip.Portal>
								<Tooltip.Positioner side="top">
									<Tooltip.Popup>{pinned ? t("unpinShort") : t("pinShort")}</Tooltip.Popup>
								</Tooltip.Positioner>
							</Tooltip.Portal>
						</Tooltip.Root>
					</div>
				);
			})}
		</section>
	);
}

/**
 * The launcher's part in every session's frame, also while it is closed (a side entry's `commands`): it tells the
 * title bar's toggle that a session's area is on the page and how to open the launcher in it, for an area nothing
 * else of ours is drawn in (a reader with no composer). It also takes a chat's "Mark as unread" back as the chat is
 * opened (unread.tsx). Draws nothing.
 */
export function LauncherDoor({ session, open }: SideCommandsProps<undefined>) {
	useOpened(session);
	// The frame hands a new function each render: the one of the moment is called.
	const opened = useEffectEvent(() => open());
	useEffect(() => areas.opener(() => opened()), []);
	return null;
}
