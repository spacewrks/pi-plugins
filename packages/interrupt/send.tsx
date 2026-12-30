// How a message is sent while Pi works. Enter is Pi's own and always sends a steer; what the person's mode asks beyond
// that happens once their message waits in the queue: `interrupt` has it read now, `queue` lets it wait until the run
// ended, `steer` leaves it. The key of `SendInterrupt` interrupts in any mode, and the button does for a steer that
// waits. Beside them, the row above the composer (dock.tsx) shows what goes on in the background.

import { Composer, IconButton, Tooltip } from "@earendil-works/elanor-react";
import {
	CheckIcon,
	type Command,
	ErrorLine,
	ExpandMoreIcon,
	LayersIcon,
	Menu,
	SubdirectoryArrowRightIcon,
	useAction,
	useCommand,
	useCommandKeys,
	useHeld,
	useMe,
	useMessages,
	usePopup,
} from "@earendil-works/pi-roam/v1/web";
import { usePreference } from "@earendil-works/pi-roam/v1/web/preferences";
import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { type ComponentType, useCallback, useContext, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Interrupts, type SendMode, SendModePreference } from "./contract.ts";
import { DockRow } from "./dock.tsx";
import styles from "./interrupt.module.css";
import { InterruptIcon } from "./interrupt-icon.tsx";
import { JobsBar } from "./jobs-bar.tsx";
import { messages } from "./messages.ts";
import { interruptPlugin } from "./plugin.ts";

/** Sends the message as an interrupt, whatever the mode; the person may change its key in the keys editor. */
export const SendInterrupt: Command = {
	id: interruptPlugin.id("send"),
	title: messages.message("command"),
	icon: InterruptIcon,
	keys: ["alt+shift+enter"],
};

const READ = ["main", "busy", "waiting", "running"] as const;
const NONE: readonly never[] = [];

/** How long a message sent with the key may take to reach the queue (its files upload first). */
const ARRIVES_MS = 30_000;

export function SendControls({ where: { session, conversation } }: ComposerButtonProps) {
	const { t } = useMessages(messages);
	const me = useMe();
	const keys = useCommandKeys(SendInterrupt);
	const composer = Composer.useActions();
	const { empty } = Composer.useStatus();
	const row = useContext(DockRow);
	const [mode] = usePreference(SendModePreference);
	const hold = useHeld(
		Interrupts,
		session === undefined || conversation === undefined ? undefined : { session, conversation },
		READ,
	);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const busy = held?.data.busy ?? false;
	const waiting = held?.data.waiting ?? NONE;
	const running = held?.data.running ?? NONE;
	const stop = held?.can.stop; // undefined without Stop
	const send = held?.can.send;
	const { overlap, pending, error } = useAction(held);
	// Calls may overlap: a message sent right after another has to be read now too.
	const interrupt = useCallback(() => {
		if (stop !== undefined) void overlap((ctx) => stop.interrupt(ctx));
	}, [overlap, stop]);

	const person = me?.kind === "person" ? me.person : undefined;
	/** The person's steers seen so far; none seen before the first answer: what waited already stays as it is. */
	const seen = useRef<ReadonlySet<number>>(undefined);
	/** Until when the next message that arrives was sent with the key. */
	const keyed = useRef<number>(undefined);
	const ready = held !== undefined;
	useEffect(() => {
		if (!ready) return;
		const mine = waiting.filter((steer) => steer.person === person).map(({ item }) => item);
		const arrived = seen.current === undefined ? [] : mine.filter((item) => !seen.current!.has(item));
		seen.current = new Set(mine);
		// Over also when the run ended first: the message then started the next one.
		const byKey = keyed.current !== undefined && Date.now() < keyed.current;
		if (arrived.length > 0 || !busy) keyed.current = undefined;
		if (arrived.length === 0) return;
		if (byKey || mode === "interrupt") interrupt();
		else if (mode === "queue" && send !== undefined) {
			for (const item of arrived) void overlap((ctx) => send.queue({ item }, ctx));
		}
	}, [ready, busy, waiting, person, mode, interrupt, send, overlap]);

	const sendNow = () => {
		if (busy) keyed.current = Date.now() + ARRIVES_MS;
		composer.submit();
	};
	const waits = waiting.length > 0;
	useCommand(SendInterrupt, stop === undefined ? undefined : !empty ? sendNow : waits ? interrupt : undefined);

	if (session === undefined || conversation === undefined) return null;
	return (
		<>
			{row === null || running.length === 0
				? null
				: createPortal(<JobsBar conversation={conversation} jobs={running} session={session} />, row)}
			{send === undefined || held?.data.main !== true ? null : <ModePicker />}
			{stop === undefined || !busy || !waits ? null : (
				<Tooltip.Root>
					<Tooltip.Trigger
						render={
							<IconButton
								aria-label={t("interrupt")}
								data-interrupt=""
								density="default"
								disabled={pending}
								hierarchy="tertiary"
								onClick={interrupt}
							/>
						}
					>
						<InterruptIcon />
					</Tooltip.Trigger>
					<Tooltip.Portal>
						<Tooltip.Positioner side="top">
							<Tooltip.Popup>
								{error ?? (keys === null ? t("interrupt") : t("interruptKeys", keys))}
							</Tooltip.Popup>
						</Tooltip.Positioner>
					</Tooltip.Portal>
				</Tooltip.Root>
			)}
		</>
	);
}

const MODES = [
	["queue", LayersIcon],
	["steer", SubdirectoryArrowRightIcon],
	["interrupt", InterruptIcon],
] as const satisfies readonly (readonly [SendMode, ComponentType])[];

/** What Enter does while Pi works, and the choice of it. The menu closes once a choice is saved; a refusal shows in it. */
function ModePicker() {
	const { t } = useMessages(messages);
	const popup = usePopup();
	const [mode, setMode] = usePreference(SendModePreference);
	const { overlap, error } = useAction();
	const pick = async (next: SendMode) => {
		if ((await overlap((ctx) => setMode(next, ctx))).kind === "done") popup.onOpenChange(false);
	};
	return (
		<Menu.Root popup={popup}>
			<Menu.Trigger
				render={
					<button
						aria-label={t("mode", t(mode))}
						className={styles.mode}
						data-interrupt-mode={mode}
						type="button"
					/>
				}
			>
				{t(mode)}
				<ExpandMoreIcon />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align="end" side="top" sideOffset={4}>
					<Menu.Popup aria-label={t("modeTitle")} className={styles.modes}>
						{MODES.map(([each, Icon]) => (
							<Menu.Item
								aria-checked={each === mode}
								closeOnClick={false}
								data-interrupt-pick={each}
								endAdornment={each === mode ? <CheckIcon /> : null}
								icon={<Icon />}
								key={each}
								onClick={() => void pick(each)}
								role="menuitemradio"
							>
								{t(each)}
							</Menu.Item>
						))}
						<ErrorLine text={error} />
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}
