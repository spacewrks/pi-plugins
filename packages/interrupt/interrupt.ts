// The interrupt, on the session's worker. A steer waits in Durable's inbox until the round of tool calls that runs has
// ended, or until the reply being written has. So:
//
// - While tools run, nothing is stopped: the scripts and commands among them go on in the background (background.ts),
//   which ends the round. The run goes on, the waiting steers are placed, and the model reads them next. Any other tool
//   is quick, and is waited for.
// - While the model writes (or a request is retried), nothing runs that could go on, so the run itself is aborted.
//   Aborting its task leaves the inbox alone, unlike a Stop (`Conversation.abort`), which withdraws people's messages; a
//   `continue` then places what waits and starts the next run with it.
//
// A subagent's conversation is left alone: whoever sent its task waits for the run to answer, and an abort that is no
// counted Stop would leave them without a report.

import {
	awaitWithContext,
	BACKGROUND_CONTEXT,
	type Context,
	type PersonId,
	reportError,
} from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationId, drawnInput, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	InboxDoc,
	type InboxState,
	LiveDoc,
	type TaskId,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { moveToBackground } from "./background.ts";

/** A person's steer that waits: its item in the queue, and who sent it. */
export type Waiting = { readonly item: number; readonly person: PersonId };

/** The people's steers waiting in `inbox`; a follow-up is meant to wait, and a subagent's report interrupts nothing. */
export function waitingSteers(inbox: Readonly<InboxState> | null | undefined): Waiting[] {
	return (inbox?.items ?? []).flatMap((item) => {
		// A widget's send is drawn: nobody typed it to interrupt anything.
		if (item.mode !== "steer" || drawnInput(item.entry) !== undefined) return [];
		const author = inputAuthor(item.entry);
		return author?.kind === "person" ? [{ item: item.id, person: author.person }] : [];
	});
}

/** How long an interrupt keeps trying: a round may start its calls one by one, and another tool may take a while. */
const GIVE_UP_MS = 15_000;

/** The pause before looking again while the round has not ended yet. */
const LOOK_AGAIN_MS = 25;

/**
 * Makes the agent of `conversation` read the people's waiting steers now (see the file's head); nothing when none
 * waits. Once begun it runs to its end also when `context` is cancelled (the page closed): stopped halfway, the run
 * would be over with the message still queued.
 */
export async function interrupt(open: OpenHarness, conversation: ConversationKey, context: Context): Promise<void> {
	// An abort resumes the whole harness, so its parts must be ready first, as for a Stop.
	await open.ready(context);
	context.abortSignal?.throwIfAborted();
	if (open.closing) return;
	const work = interrupted(open, conversationId(conversation), BACKGROUND_CONTEXT);
	work.catch((error: unknown) => {
		if (context.abortSignal?.aborted === true) reportError("interrupt: an interrupt", error, BACKGROUND_CONTEXT);
	});
	return awaitWithContext(work, context);
}

async function interrupted(open: OpenHarness, id: ConversationId, context: Context): Promise<void> {
	const { durable } = open;
	const wanted = (await durable.commit((tx) => look(tx, id), context)).waiting;
	const until = Date.now() + GIVE_UP_MS;
	while (wanted.length > 0 && !open.closing && Date.now() < until) {
		const now = await durable.commit((tx) => look(tx, id), context);
		// One of them placed or taken back: this interrupt is over, and must not touch the run that reads them.
		if (!wanted.every((item) => now.waiting.includes(item))) return;
		if (now.run === undefined) return resume(open, id, context);
		if (now.calls === undefined) {
			await durable.abortTask(now.run, context);
			await durable.waitForTask(now.run, context);
		} else {
			const running = now.calls;
			if (running.size > 0) await durable.commit((tx) => moveToBackground(tx, id, running), context);
			await new Promise((done) => setTimeout(done, LOOK_AGAIN_MS));
		}
	}
}

/** What conversation `id` does, read at one moment. */
type Look = {
	/** The items of the people's waiting steers; none for a subagent's conversation. */
	readonly waiting: readonly number[];
	/** The run's task, while one goes on. */
	readonly run: TaskId | undefined;
	/** The ids of the running calls of the round that has not ended; `undefined` outside a round. */
	readonly calls: ReadonlySet<string> | undefined;
};

async function look(tx: Tx, id: ConversationId): Promise<Look> {
	const subagent = (await tx.conversation(id))?.owner !== undefined;
	const inbox = await tx.doc(InboxDoc, id);
	const live = await tx.doc(LiveDoc, id);
	return {
		waiting: subagent ? [] : waitingSteers(inbox).map(({ item }) => item),
		run: live.run?.taskId,
		calls: live.tools && new Set(live.tools.flatMap(({ status, callId }) => (status === "done" ? [] : [callId]))),
	};
}

/** Starts the next run with what waits in conversation `id`, unless another send already did. */
async function resume(open: OpenHarness, id: ConversationId, context: Context): Promise<void> {
	const conversation = await open.durable.conversation(id, context);
	await conversation?.commit(async (tx) => {
		const now = await look(tx, id);
		if (now.run === undefined && now.waiting.length > 0) await conversation.admit(tx, { type: "continue" });
	}, context);
}

/** Lets person `person`'s waiting steer `item` wait until the run ended; nothing when it was placed meanwhile. */
export async function queueSteer(
	open: OpenHarness,
	conversation: ConversationKey,
	item: number,
	person: PersonId,
	context: Context,
): Promise<void> {
	const id = conversationId(conversation);
	await open.durable.commit(async (tx) => {
		const inbox = await tx.doc(InboxDoc, id);
		if (!waitingSteers(inbox).some((steer) => steer.item === item && steer.person === person)) return;
		const queued = inbox.items.find((each) => each.id === item);
		if (queued?.mode === "steer") queued.mode = "followUp";
	}, context);
}
