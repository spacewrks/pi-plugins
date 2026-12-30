// A job's panel beside the transcript: a script's steps with the output of each, a command's output, live while it
// runs, with Stop; and what was run.

import { Button } from "@earendil-works/elanor-react";
import { checkValue, int } from "@earendil-works/pi-roam/v1";
import { ErrorLine, plugin, type RouteShape, useAction, useHeld, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Interrupts, type Job, type JobCall, JobView } from "./contract.ts";
import styles from "./interrupt.module.css";
import { isShell, JobMark, JobTime } from "./job-look.tsx";
import { messages } from "./messages.ts";

export const JobPane = plugin("spacewrks.interrupt").sidePart<number | undefined>("jobs");

const JobId = int({ min: 1 });

/** The panel's piece of the address: a job's number, or none. */
export const jobRoute: RouteShape<number | undefined> = {
	parse: ([job, ...rest]) => {
		if (job === undefined) return { value: undefined, inner: [] };
		const id = Number(job);
		return rest.length > 0 || checkValue(JobId, id) !== undefined ? undefined : { value: id, inner: [] };
	},
	format: (job) => (job === undefined ? [] : [String(job)]),
};

const READ = ["job"] as const;
const NOTHING = [] as const;

export function JobPanel({ session, conversation, route }: SidePartProps<number | undefined>) {
	const { t } = useMessages(messages);
	const id = route.value;
	const params = useMemo(
		() => (id === undefined ? undefined : { session, conversation, job: id }),
		[session, conversation, id],
	);
	const hold = useHeld(JobView, params, READ);
	if (id === undefined || hold.kind === "unavailable") return <p className={styles.empty}>{t("noJob")}</p>;
	if (hold.kind === "failed") return <ErrorLine text={hold.error} />;
	if (hold.kind === "loading") return <p className={styles.empty}>{t("loading")}</p>;
	const { job } = hold.held.data;
	if (job === null) return <p className={styles.empty}>{t("noJob")}</p>;
	return <Shown id={id} job={job} params={{ session, conversation }} />;
}

function Shown(props: {
	readonly id: number;
	readonly job: Job;
	readonly params: {
		readonly session: SidePartProps<never>["session"];
		readonly conversation: SidePartProps<never>["conversation"];
	};
}) {
	const { id, job, params } = props;
	const { t } = useMessages(messages);
	const shell = isShell(job.tool);
	const running = job.status === "running";
	return (
		<div className={styles.panel} data-interrupt-panel={job.status}>
			<div className={styles.head}>
				<JobMark status={job.status} />
				<div className={styles.words}>
					<h2 className={styles.title}>{job.what}</h2>
					<span className={styles.now}>
						{t(job.status)} <JobTime from={job.startedAt} to={job.endedAt} />
					</span>
				</div>
				{running ? <StopJob job={id} params={params} what={job.what} /> : null}
			</div>
			{job.earlier > 0 ? <p className={styles.empty}>{t("earlier", job.earlier)}</p> : null}
			{job.calls.length === 0 ? null : (
				<ol className={styles.steps}>
					{job.calls.map((call) => (
						<Step call={call} key={call.key} live={running} />
					))}
				</ol>
			)}
			{shell || !running ? (
				<section>
					<h3 className={styles.heading}>{t("output")}</h3>
					{job.output.trim() === "" ? (
						<p className={styles.empty}>{t(running ? "noOutput" : "noOutputEnded")}</p>
					) : (
						<Output text={job.output} />
					)}
				</section>
			) : null}
			<details>
				<summary className={styles.heading}>{t(shell ? "shellCommand" : "script")}</summary>
				<pre className={styles.code}>{job.input}</pre>
			</details>
		</div>
	);
}

/** One call a script made; the one it is at shows its output, any other on a press. */
function Step({ call, live }: { readonly call: JobCall; readonly live: boolean }) {
	const at = live && call.status === "running";
	const head = (
		<>
			<JobMark status={call.status === "running" && !live ? "stopped" : call.status} />
			<span className={styles.stepLabel}>{call.label}</span>
			{at ? (
				<JobTime from={call.startedAt} to={undefined} />
			) : call.durationMs === undefined ? null : (
				<JobTime from={0} to={call.durationMs} />
			)}
		</>
	);
	if (call.output.trim() === "") return <li className={styles.step}>{head}</li>;
	return (
		<li>
			{/* Keyed by whether it runs: a step that ends closes, one the reader opens stays as they left it. */}
			<details key={String(at)} open={at}>
				<summary className={styles.step}>{head}</summary>
				<Output text={call.output} />
			</details>
		</li>
	);
}

/** An output's end, following it as it grows unless the reader scrolled up. */
function Output({ text }: { readonly text: string }) {
	const element = useRef<HTMLPreElement>(null);
	const follows = useRef(true);
	// biome-ignore lint/correctness/useExhaustiveDependencies: runs as the text grows.
	useLayoutEffect(() => {
		const { current } = element;
		if (current !== null && follows.current) current.scrollTop = current.scrollHeight;
	}, [text]);
	return (
		<pre
			className={styles.code}
			onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
				follows.current = scrollHeight - scrollTop - clientHeight < 24;
			}}
			ref={element}
		>
			{text}
		</pre>
	);
}

/** Stops job `job`, for whoever may. */
export function StopJob(props: {
	readonly job: number;
	readonly what: string;
	readonly params: Parameters<typeof Shown>[0]["params"];
}) {
	const { t } = useMessages(messages);
	const { job, what, params } = props;
	const hold = useHeld(Interrupts, params, NOTHING);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const stop = held?.can.stop;
	const { run, pending, error } = useAction(held);
	if (stop === undefined) return null;
	return (
		<>
			<Button
				aria-label={t("stopJob", what)}
				density="compact"
				hierarchy="secondary"
				onClick={() => run((ctx) => stop.stopJob({ job }, ctx))}
				pending={pending}
			>
				{t("stop")}
			</Button>
			<ErrorLine text={error} />
		</>
	);
}
