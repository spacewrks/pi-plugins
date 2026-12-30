// A job in the transcript: a line where it went to the background, live until it ends and then saying how it did; and
// the message that brought its result to the agent, in a line. A press opens the job's panel.

import { ChevronRightIcon, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type EntryRendererProps, useSessionSide } from "@earendil-works/pi-roam/v1/web/transcript";
import { useMemo } from "react";
import { type Job, JobView } from "./contract.ts";
import styles from "./interrupt.module.css";
import { isShell, JobMark, JobNow, JobTime } from "./job-look.tsx";
import { JobPane } from "./job-panel.tsx";
import { messages } from "./messages.ts";

/** The name in the message that a job ended, on a line or so: a command can be long, and its panel has it whole. */
const short = (what: string) => (what.length > 60 ? `${what.slice(0, 59).trimEnd()}…` : what);

type Moved = { readonly job: number; readonly tool: string; readonly what: string };
type Ended = { readonly job: number; readonly what: string; readonly failed: boolean; readonly seconds: number };

const READ = ["job"] as const;

export function JobEntry({ entry, session, conversation }: EntryRendererProps<Moved>) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const { job: id, tool, what } = entry.data;
	const params = useMemo(() => ({ session, conversation, job: id }), [session, conversation, id]);
	const hold = useHeld(JobView, params, READ);
	const job = hold.kind === "ready" ? (hold.held.data.job ?? undefined) : undefined;
	const status = job?.status;
	const line = (
		<>
			{status === undefined ? <span className={styles.mark} /> : <JobMark status={status} />}
			<span className={styles.words}>
				<span className={styles.top}>
					<span className={styles.what}>{what}</span>
					{status === undefined ? null : (
						<span className={styles.status} data-status={status}>
							{t(status)}
						</span>
					)}
				</span>
				{job === undefined ? null : <JobDetail job={job} tool={tool} />}
			</span>
			{job === undefined ? null : <JobTime from={job.startedAt} to={job.endedAt} />}
		</>
	);
	if (side === undefined) return <div className={styles.entry}>{line}</div>;
	return (
		<button
			className={styles.entry}
			data-interrupt-job={id}
			data-status={status}
			onClick={() => side.open(JobPane, id)}
			type="button"
		>
			{line}
			<ChevronRightIcon className={styles.chevron} />
		</button>
	);
}

/** Under a job's name: what it is at while it runs, the last it said once it ended. */
function JobDetail({ job, tool }: { readonly job: Job; readonly tool: string }) {
	if (job.status === "running") {
		const now = job.calls.at(-1)?.label ?? lastLine(job.output);
		return <JobNow job={{ tool, now, steps: isShell(tool) ? 0 : job.earlier + job.calls.length }} />;
	}
	const last = lastLine(job.output);
	return last === "" ? null : (
		<span className={styles.now}>
			<span className={styles.nowText}>{last}</span>
		</span>
	);
}

const lastLine = (output: string) =>
	output
		.split("\n")
		.map((line) => line.trim())
		.findLast((line) => line !== "") ?? "";

export function JobEndedLine({ entry }: EntryRendererProps<Ended>) {
	const { t } = useMessages(messages);
	const side = useSessionSide();
	const { job, what, failed, seconds } = entry.data;
	const words = t("endedIn", short(what), failed, seconds);
	if (side === undefined) return <span>{words}</span>;
	return (
		<button className={styles.ended} onClick={() => side.open(JobPane, job)} type="button">
			{words}
		</button>
	);
}
