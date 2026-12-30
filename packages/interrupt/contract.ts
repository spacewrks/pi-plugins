// What the page asks a session's worker about interrupting its main conversation and about what goes on in the
// background there. The ticks are named like the session's agent thing's, so `admitBySessionAccess` gives each caller
// what they may do with the agent: whoever may Stop it may interrupt it and stop what is in the background.

import {
	arr,
	bool,
	int,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	PersonId,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { interruptPlugin } from "./plugin.ts";

/** What Enter does with a message while Pi works. */
export const SendMode = oneOf("queue", "steer", "interrupt");
export type SendMode = Static<typeof SendMode>;

/** A person's send mode, on all their pages. */
export const SendModePreference = interruptPlugin.preference<SendMode>("send-mode", {
	version: 1,
	schema: SendMode,
	default: "interrupt",
});

/** One call a script made: its tool and what it was asked, in a line; the end of its output. */
export const JobCall = obj({
	key: str(),
	tool: str(),
	label: str(),
	status: oneOf("running", "done", "failed"),
	startedAt: num(),
	durationMs: opt(num()),
	output: str(),
});
export type JobCall = Static<typeof JobCall>;

/** A script or command that went to the background, from its start to its end and after. */
export const Job = obj({
	tool: str(),
	/** Its first line: a script's opening comment, a command. */
	what: str(),
	/** The script or the command, its start when it is long. */
	input: str(),
	status: oneOf("running", "finished", "failed", "stopped"),
	startedAt: num(),
	endedAt: opt(num()),
	/** A script's newest calls, and how many came before them. */
	calls: arr(JobCall),
	earlier: int({ min: 0 }),
	/** The end of its output. */
	output: str(),
});
export type Job = Static<typeof Job>;

/** What the chip above the composer and its list show of a job that runs. */
export const RunningJob = obj({
	job: int({ min: 1 }),
	tool: str(),
	what: str(),
	startedAt: num(),
	/** What it is at: a script's newest call, a command's last line of output; empty before there is any. */
	now: str(),
	/** How many calls a script made. */
	steps: int({ min: 0 }),
});
export type RunningJob = Static<typeof RunningJob>;

const JobRef = obj({ job: int({ min: 1 }) });

export const Interrupts = interruptPlugin.remote("interrupts", {
	version: 2,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {
		/** Whether people talk to it here: a subagent's conversation has no modes and nothing in the background. */
		main: bool(),
		busy: bool(),
		waiting: arr(obj({ item: int({ min: 1 }), person: PersonId })),
		running: arr(RunningJob),
	},
	methods: {
		/** Has the waiting steers read now, what runs going on in the background; nothing when none waits. */
		interrupt: method(),
		/** Lets a waiting steer of the caller's wait until the run ended instead. */
		queue: method(obj({ item: int({ min: 1 }) })),
		stopJob: method(JobRef),
	},
	ticks: {
		read: { gives: ["main", "busy", "waiting", "running"] },
		send: { gives: ["queue"] },
		stop: { gives: ["interrupt", "stopJob"] },
	},
});

/** One job of a conversation, live while it runs; `null` when there is none by that number. */
export const JobView = interruptPlugin.remote("job", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey, job: int({ min: 1 }) },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { job: union([Job, nul()]) },
	ticks: { read: { gives: ["job"] } },
});

/** Where a job went to the background, in the transcript. Its state is its `JobView`'s. */
export const JobMoved = interruptPlugin.entry<{ job: number; tool: string; what: string }>("job-moved");

/** The message that brings a job's result to the agent, drawn in a line: its text is for the agent. */
export const JobEnded = interruptPlugin.entry<{ job: number; what: string; failed: boolean; seconds: number }>(
	"job-ended",
);

/** What tells the agent that a person stopped a job, without starting a run; `JobMoved` says it to people. */
export const JobStopped = interruptPlugin.entry<{ job: number }>("job-stopped");
