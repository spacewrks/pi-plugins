// Serves `Interrupts` and `JobView` on a session's worker, and gives its conversations the extensions that let scripts
// and commands go on in the background.

import { type Context, contribute, defineFacet, forbidden, until } from "@earendil-works/pi-roam/v1";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import {
	admitBySessionAccess,
	type ConversationId,
	InboxDoc,
	type InboxState,
	LiveDoc,
	type LiveState,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type OpenHarness, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { backgroundExtensions, CallsDoc, runningJobs, stopJob } from "./background.ts";
import { Interrupts, type Job, JobView } from "./contract.ts";
import { interrupt, queueSteer, waitingSteers } from "./interrupt.ts";
import { JobDoc } from "./job-log.ts";
import { interruptPlugin } from "./plugin.ts";

/** What a follow gives where there is nothing to follow. */
const NOTHING = { value: null, detach: () => {} };

/** Whether people talk to `id` here: a conversation of the session that is no subagent's. */
async function topLevel(open: OpenHarness, id: ConversationId, ctx: Context): Promise<boolean> {
	const record = await open.durable.commit((tx) => tx.conversation(id), ctx);
	return record !== undefined && record.owner === undefined;
}

export default defineFacet((host) => {
	contribute(host, interruptPlugin.id("background"), (self) => {
		const harness = self.registry(SessionHarness);
		self.contribute(
			HarnessPlugins,
			backgroundExtensions(() => harness.value),
		);
	});
	host.serve(
		Interrupts,
		({ conversation }, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			self.retryOn(harness);
			const id = conversationId(conversation);
			const opened = async (ctx: Context) => (await until(harness, (found) => found !== undefined, ctx))!;
			const inbox = self.follow(harness, async (open: OpenHarness, observer, ctx) =>
				(await topLevel(open, id, ctx))
					? ((await open.durable.observeDoc(InboxDoc, id, observer, ctx)) ?? NOTHING)
					: NOTHING,
			);
			const main = self.follow(harness, async (open: OpenHarness, _observer, ctx) => ({
				value: await topLevel(open, id, ctx),
				detach: () => {},
			}));
			const live = self.follow(harness, async (open: OpenHarness, observer, ctx) =>
				(await topLevel(open, id, ctx))
					? ((await open.durable.observeDoc(LiveDoc, id, observer, ctx)) ?? NOTHING)
					: NOTHING,
			);
			const calls = self.follow(harness, async (open: OpenHarness, observer, ctx) => {
				if (!(await topLevel(open, id, ctx))) return NOTHING;
				// Made when the conversation has none yet: only a document that is there can be observed.
				await open.durable.commit(async (tx) => void (await tx.doc(CallsDoc, id)), ctx);
				return (await open.durable.observeDoc(CallsDoc, id, observer, ctx)) ?? NOTHING;
			});
			return {
				// Casts: a followed value is JSON to Chord; these are the documents observed above.
				main: () => self.derive([main], ([value]) => value === true),
				busy: () => self.derive([live], ([value]) => (value as LiveState | null)?.run !== undefined),
				waiting: () => self.derive([inbox], ([value]) => waitingSteers(value as InboxState | null)),
				running: () =>
					self.derive([calls], ([value]) =>
						runningJobs((value as { readonly calls: Parameters<typeof runningJobs>[0] } | null)?.calls),
					),
				interrupt: async (ctx) => {
					await interrupt(await opened(ctx), conversation, ctx);
					return null;
				},
				queue: async ({ item }, ctx) => {
					if (ctx.principal?.kind !== "person") throw forbidden("interrupt: only its sender queues a message");
					await queueSteer(await opened(ctx), conversation, item, ctx.principal.person, ctx);
					return null;
				},
				stopJob: async ({ job }, ctx) => {
					await stopJob(await opened(ctx), id, job, ctx);
					return null;
				},
			};
		},
		{ admit: admitBySessionAccess(Interrupts) },
	);
	host.serve(
		JobView,
		({ conversation, job }, _principal, _admitted, self) => {
			const harness = self.registry(SessionHarness);
			self.retryOn(harness);
			const id = conversationId(conversation);
			const doc = self.follow(
				harness,
				async (open: OpenHarness, observer, ctx) =>
					(await open.durable.observeDoc(JobDoc, id, String(job), observer, ctx)) ?? NOTHING,
			);
			return { job: () => self.derive([doc], ([value]) => value as Job | null) };
		},
		{ admit: admitBySessionAccess(JobView) },
	);
});
