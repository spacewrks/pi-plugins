// How a job looks wherever it shows: its mark, its words, its time.

import {
	CheckIcon,
	CodeIcon,
	ErrorIcon,
	StopCircleIcon,
	TerminalIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { useEffect, useState } from "react";
import type { Job, RunningJob } from "./contract.ts";
import styles from "./interrupt.module.css";
import { messages } from "./messages.ts";

export { CodeIcon as BackgroundIcon };

const SHELLS: readonly string[] = ["bash", "powershell"];
/** Whether `tool` runs a command, not a script or another call. */
export const isShell = (tool: string) => SHELLS.includes(tool);

export function JobMark({ status }: { readonly status: Job["status"] | "done" }) {
	return (
		<span aria-hidden className={styles.mark} data-status={status}>
			{status === "running" ? (
				<WorkingMark working />
			) : status === "failed" ? (
				<ErrorIcon />
			) : status === "stopped" ? (
				<StopCircleIcon />
			) : (
				<CheckIcon />
			)}
		</span>
	);
}

/** What a job is at: its newest step with its number, or a command's last line. */
export function JobNow({ job }: { readonly job: Pick<RunningJob, "tool" | "now" | "steps"> }) {
	const { t } = useMessages(messages);
	if (job.now === "") return null;
	return (
		<span className={styles.now}>
			{isShell(job.tool) ? <TerminalIcon /> : <CodeIcon />}
			<span className={styles.nowText}>{job.now}</span>
			{job.steps > 0 ? <span className={styles.nowStep}>{t("step", job.steps)}</span> : null}
		</span>
	);
}

/** How long it ran, or runs: then counting each second. Hidden from screen readers, which would read each second. */
export function JobTime({ from, to }: { readonly from: number; readonly to: number | undefined }) {
	const { t } = useMessages(messages);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		if (to !== undefined) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [to]);
	return (
		<span aria-hidden={to === undefined} className={styles.time}>
			{t("clock", Math.max(0, Math.round(((to ?? now) - from) / 1000)))}
		</span>
	);
}
