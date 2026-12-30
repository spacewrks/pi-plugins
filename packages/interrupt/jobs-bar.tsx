// What goes on in the background, right above the composer: a chip counting it, while there is any; its press lists
// each job with what it is at, and Stop; a job's press opens its panel. As the subagents' summary looks.

import { Chip } from "@earendil-works/elanor-react";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { Popover, useMessages, usePopup } from "@earendil-works/pi-roam/v1/web";
import { useSessionSide, WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import { useRef } from "react";
import type { RunningJob } from "./contract.ts";
import styles from "./interrupt.module.css";
import { isShell, JobMark, JobNow, JobTime } from "./job-look.tsx";
import { JobPane, StopJob } from "./job-panel.tsx";
import { messages } from "./messages.ts";

export function JobsBar(props: {
	readonly jobs: readonly RunningJob[];
	readonly session: SessionId;
	readonly conversation: ConversationKey;
}) {
	const { jobs, session, conversation } = props;
	const { t } = useMessages(messages);
	const popup = usePopup();
	const side = useSessionSide();
	const line = useRef<HTMLDivElement>(null);
	const commands = jobs.filter(({ tool }) => isShell(tool)).length;
	const scripts = jobs.length - commands;
	const counts = [...(scripts > 0 ? [t("scripts", scripts)] : []), ...(commands > 0 ? [t("commands", commands)] : [])];
	return (
		<div className={styles.bar} data-interrupt-bar="" ref={line}>
			<Popover.Root popup={popup}>
				<Popover.Trigger
					render={
						<Chip.Root
							className={styles.chip}
							render={<button aria-label={[t("background"), ...counts].join(", ")} type="button" />}
							variant="soft"
						/>
					}
				>
					<Chip.Icon>
						<WorkingMark working />
					</Chip.Icon>
					<Chip.Label>
						<span className={styles.chipTitle}>{t("background")}</span>
						{counts.map((words) => (
							<span className={styles.count} key={words}>
								{words}
							</span>
						))}
					</Chip.Label>
				</Popover.Trigger>
				<Popover.Portal>
					<Popover.Positioner align="start" anchor={line} side="top" sideOffset={8}>
						<Popover.Popup className={styles.list} data-interrupt-list="">
							<Popover.Title className={styles.listTitle}>{t("background")}</Popover.Title>
							<ul className={styles.jobs}>
								{jobs.map((job) => (
									<li className={styles.row} key={job.job}>
										<button
											aria-label={t("openJob", job.what)}
											className={styles.rowOpen}
											disabled={side === undefined}
											onClick={() => {
												popup.onOpenChange(false);
												side?.open(JobPane, job.job);
											}}
											type="button"
										>
											<JobMark status="running" />
											<span className={styles.words}>
												<span className={styles.what}>{job.what}</span>
												<JobNow job={job} />
											</span>
											<JobTime from={job.startedAt} to={undefined} />
										</button>
										<StopJob job={job.job} params={{ session, conversation }} what={job.what} />
									</li>
								))}
							</ul>
						</Popover.Popup>
					</Popover.Positioner>
				</Popover.Portal>
			</Popover.Root>
		</div>
	);
}
