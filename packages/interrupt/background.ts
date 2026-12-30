// Scripts and shell commands that can go on in the background. A tool call can't be taken out of the run that waits for
// it once it runs: the round ends only with the call, and what the call started ends with it. So in a top-level
// conversation each of these calls runs from its start in a background task of its own (the runner), and the call the
// model made only waits for it (the foreground):
//
// - It ends while the call waits: the call answers exactly what the tool answered (its result, its output as it came).
// - A person interrupts: the call is marked `moved` in `CallsDoc`, answers "still running", and the round ends, so the
//   model reads the person's message. The runner goes on, and sends its result to the conversation once it ends.
// - A Stop while the call waits stops the runner too (`stopWithCall`). A Stop never reaches a moved one: the agent stops
//   it with the `stop` tool.
//
// The runner runs the tool as a nested call of Durable's own, so the tool's hooks, a script's own calls and its resume
// after a restart work as in any call. The live output and the exact result pass from it to the waiting call in memory;
// after a restart the call answers from the stored result.

import { arr, described, invalid, num, obj, str } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	defineDoc,
	defineExtension,
	defineTask,
	type Extension,
	hook,
	NestedCallDoc,
	type NestedCallOptions,
	type NestedToolCall,
	type NestedToolExecutionResult,
	type TaskId,
	type ToolExecutionApi,
	type ToolExecutionResult,
	type ToolRegistration,
	ToolTask,
	type Tx,
	wrapTool,
} from "@earendil-works/pi-roam/v1/worker";
import { defineTool, type OpenHarness, topLevel } from "@earendil-works/pi-roam/v1/worker/harness";
import { JobEnded, JobMoved, JobStopped, type RunningJob } from "./contract.ts";
import { inputOf, JobDoc, JobLog, jobIn, tailOf } from "./job-log.ts";
import { interruptPlugin } from "./plugin.ts";

/** The tools whose calls can go on in the background: the ones that may run long. */
const TOOLS = ["codemode", "bash", "powershell"] as const;

/** A call that runs: the model's call id, its tool, what it runs in a line, and since when. */
type Call = {
	callId: string;
	tool: string;
	what: string;
	startedAt: number;
	moved?: true;
	/** What a moved one is at, and how many calls it made (`RunningJob`). */
	now?: string;
	steps?: number;
};

/** The running calls of a conversation, by their runner's task id. A fork starts with none: the runners aren't its. */
export const CallsDoc = defineDoc<{ calls: Record<string, Call> }>({
	kind: interruptPlugin.id("calls"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ calls: {} }),
	checkpointWhen: ({ calls }) => Object.keys(calls).length === 0,
});

/** The calls of `calls` in the background, as people see them. */
export function runningJobs(calls: Readonly<Record<string, Call>> | undefined): RunningJob[] {
	return Object.entries(calls ?? {}).flatMap(([job, { tool, what, startedAt, moved, now, steps }]) =>
		moved === true ? [{ job: Number(job), tool, what, startedAt, now: now ?? "", steps: steps ?? 0 }] : [],
	);
}

/**
 * Moves the calls `callIds` of conversation `id` that still run to the background, in `tx`: each gets its job and its
 * place in the transcript, right after the message that made the call.
 */
export async function moveToBackground(tx: Tx, id: ConversationId, callIds: ReadonlySet<string>): Promise<void> {
	const { calls } = await tx.doc(CallsDoc, id);
	const moved = Object.entries(calls).filter(([, call]) => callIds.has(call.callId) && call.moved !== true);
	// Every read of a table comes before the first entry is written.
	for (const [job, call] of moved) {
		const { args } = (await tx.task(Number(job) as TaskId))?.input as unknown as RunnerInput;
		const { tool, what, startedAt } = call;
		await jobIn(tx, id, job, { tool, what, input: inputOf(args), startedAt });
		call.moved = true;
	}
	for (const [job, { tool, what }] of moved) {
		await tx.appendEntry(JobMoved, id, { data: { job: Number(job), tool, what } });
	}
}

/**
 * Stops job `job` of `conversation` for a person; the agent reads that they did with its next request, without a run
 * for it. Nothing when it ended meanwhile.
 */
export async function stopJob(open: OpenHarness, conversation: ConversationId, job: number, context: Context) {
	const { durable } = open;
	const key = String(job);
	// The conversation's own list is the trust boundary: `abortTask` takes any task of the session.
	const call = (await durable.snapshot(CallsDoc, conversation, context))?.calls[key];
	if (call?.moved !== true) return;
	await durable.abortTask(taskOf(key), context);
	await durable.waitForTask(taskOf(key), context);
	if ((await durable.snapshot(JobDoc, conversation, key, context))?.status !== "stopped") return;
	const { content } = inputDraft(
		{ kind: "plugin", plugin: interruptPlugin.name, name: nameOf(call.tool) },
		`A person stopped ${nameOf(call.tool).toLowerCase()} ${job}: ${call.what}. No result comes.`,
		[],
	);
	await (await durable.conversation(conversation, context))?.submit(
		{
			type: "write",
			requestId: `${interruptPlugin.id("stopped")}:${job}`,
			entry: { kind: JobStopped.kind, data: { job }, model: [{ role: "user", content, timestamp: Date.now() }] },
		},
		context,
	);
}

const nameOf = (tool: string) => (tool === "codemode" ? "Background script" : "Background command");

// ---------------------------------------------------------------------------------------------------------------------
// In this process: what passes from a runner's tool call to the call that waits for it.

/** How a tool ended: what it returned, or what it threw. */
type Ending =
	| { readonly kind: "returned"; readonly result: ToolExecutionResult }
	| { readonly kind: "threw"; readonly error: unknown };

type Passing = {
	/** The waiting call's api, for its live output; none once it answered. */
	api: ToolExecutionApi | undefined;
	ending: Ending | undefined;
	readonly log: JobLog;
	/** The runner's task id, once the call is in the background: its log is written from then on. */
	job: string | undefined;
	/** Starts writing the log; set while the tool runs. */
	follow: (() => void) | undefined;
};

const passings = new Map<string, Passing>();
const passingKey = (conversation: ConversationId, callId: string) => `${conversation} ${callId}`;

/** The call a nested call's id names as its maker's, and its key there: `<call>/<key>`; none for a call of the model. */
function madeBy(callId: string): { readonly callId: string; readonly key: string } | undefined {
	const at = callId.lastIndexOf("/");
	return at < 0 ? undefined : { callId: callId.slice(0, at), key: callId.slice(at + 1) };
}

/**
 * Runs `base` where it is called: for the runner of a call (`runJob`); for a script, its output also shown as the
 * script's call; for anyone else plainly.
 */
async function runInner(base: ToolRegistration, args: never, api: ToolExecutionApi, context: Context) {
	const maker = madeBy(api.callId);
	if (maker !== undefined) {
		const log = passings.get(passingKey(api.conversationId, maker.callId))?.log;
		if (log === undefined) return base.execute(args, api, context);
		const text = decoded();
		const output: ToolExecutionApi["output"] = (chunk, skipped) => {
			api.output(chunk, skipped);
			log.append(text(chunk), maker.key);
		};
		return base.execute(args, { ...api, output }, context);
	}
	const key = passingKey(api.conversationId, api.callId);
	let passing = passings.get(key);
	if (passing === undefined) {
		// No call waits in this process: a job a restart resumed.
		const calls = (await api.snapshot(CallsDoc, api.conversationId, context))?.calls ?? {};
		const job = Object.keys(calls).find((id) => calls[id]?.callId === api.callId && calls[id]?.moved === true);
		if (job === undefined) return base.execute(args, api, context);
		passing = { api: undefined, ending: undefined, log: new JobLog(), job, follow: undefined };
		passings.set(key, passing);
	}
	return runJob(base, args, api, passing, context);
}

/** Decodes a stream of output chunks. */
function decoded(): (chunk: string | Uint8Array) => string {
	const decoder = new TextDecoder();
	return (chunk) => (typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }));
}

/** Runs `base` for the runner, passing what it reports to the call that waits and to the job's log. */
async function runJob(base: ToolRegistration, args: never, api: ToolExecutionApi, passing: Passing, context: Context) {
	const key = passingKey(api.conversationId, api.callId);
	const { log } = passing;
	const text = decoded();
	/** Passes one report on; the waiting call may have just answered, which refuses it. */
	const pass = (report: (to: ToolExecutionApi) => unknown) => {
		try {
			if (passing.api !== undefined) report(passing.api);
		} catch {
			passing.api = undefined;
		}
	};
	passing.follow = () => {
		const { job } = passing;
		if (job === undefined) return;
		log.follow(() =>
			api.commit(
				async (tx) => {
					const call = (await tx.doc(CallsDoc, api.conversationId)).calls[job];
					if (call?.moved !== true) return;
					call.now = log.now;
					call.steps = log.steps;
					log.into(await jobIn(tx, api.conversationId, job, { ...call, input: "" }));
				},
				context,
				{ persistence: { kind: "deferred" } },
			),
		);
	};
	passing.follow();
	const inner: ToolExecutionApi = {
		...api,
		// The model reads this result in the end, no script: the tool need not prepare a script's whole value.
		caller: "model",
		output: (chunk, skipped) => {
			api.output(chunk, skipped);
			pass((to) => to.output(chunk, skipped));
			log.append(text(chunk));
		},
		diagnostic: (diagnostic) => {
			api.diagnostic(diagnostic);
			pass((to) => to.diagnostic(diagnostic));
		},
		details: (value, detailsContext) => {
			pass((to) => void to.details(value, detailsContext).catch(() => {}));
			return api.details(value, detailsContext);
		},
		executeTool: logged(api, log),
	};
	try {
		const returned = await base.execute(args, inner, context);
		// A script that waits for a person parks and runs again: no ending yet.
		if (returned.kind === undefined) passing.ending = { kind: "returned", result: returned };
		return returned;
	} catch (error) {
		passing.ending = { kind: "threw", error };
		throw error;
	} finally {
		passing.follow = undefined;
		await log.close();
		// A moved call's last use; a waiting one still reads the ending.
		if (passing.ending !== undefined && passing.api === undefined) passings.delete(key);
	}
}

type ToolArgs = Parameters<ToolExecutionApi["executeTool"]>[1];

/** `api.executeTool`, each call it makes in `log`. */
function logged(api: ToolExecutionApi, log: JobLog): ToolExecutionApi["executeTool"] {
	const ended = (key: string, result: NestedToolExecutionResult) => {
		log.end(key, result.isError, result.durationMs, resultText(result));
		return result;
	};
	const execute = async (name: string, args: ToolArgs, context: Context, options: NestedCallOptions = {}) => {
		const key = options.key ?? String(log.steps + 1);
		log.begin(key, name, args, api.now());
		// Cast: the two overloads differ by `wait`, which `options` carries through.
		const made = (await api.executeTool(name, args, context, options as { readonly wait: false })) as
			| NestedToolCall
			| NestedToolExecutionResult;
		if (!("result" in made)) return ended(key, made);
		return { ...made, result: async (resultContext: Context) => ended(key, await made.result(resultContext)) };
	};
	return execute as ToolExecutionApi["executeTool"];
}

type Context = Parameters<ToolRegistration["execute"]>[2];

// ---------------------------------------------------------------------------------------------------------------------
// The runner.

type RunnerInput = {
	readonly callId: string;
	/** The waiting call's task. */
	readonly parent: TaskId;
	readonly tool: string;
	readonly args: { readonly [key: string]: never };
	readonly what: string;
};
type RunnerState = { phase: "start" } | { phase: "ended"; startedAt: number };

/** The key of the runner's one nested call, and of the runner itself in the waiting call. */
const KEY = "background";

const Runner = defineTask<RunnerInput, RunnerState, NestedToolExecutionResult | null>({
	// Its stored name: renaming it would orphan stored tasks.
	name: interruptPlugin.id("runner"),
	version: 1,
	initial: () => ({ phase: "start" }),
	phases: {
		start: (task, runtime, context) =>
			runtime.commit(async (tx) => {
				const { callId, parent, tool, args, what } = task.input;
				// Stopped before it started.
				const waiting = await tx.task(parent);
				if (waiting === undefined || waiting.abortRequested || waiting.state.status === "terminal") {
					return { status: "terminal", outcome: { status: "aborted" } };
				}
				const nested = await tx.doc(NestedCallDoc, runtime.taskId, KEY, null);
				const { calls } = await tx.doc(CallsDoc, runtime.conversationId);
				const child = await tx.createTask(
					ToolTask,
					{
						kind: "nested",
						parent: runtime.taskId,
						parentCallId: callId,
						key: KEY,
						// The model's own call id: a script's calls then show below the call people see.
						call: { type: "toolCall", id: callId, name: tool, arguments: args },
					},
					{ ownership: { kind: "task", taskId: runtime.taskId } },
				);
				nested.kind = "nested";
				nested.taskId = child;
				const startedAt = runtime.now();
				calls[runtime.taskId] = { callId, tool, what, startedAt };
				return { status: "waiting", checkpoint: { phase: "ended", startedAt }, on: [child], policy: "allSettled" };
			}, context),
		ended: async (task, runtime, context) => {
			const conversation = await runtime.conversation(runtime.conversationId, context);
			return runtime.commit(async (tx) => {
				const stored = (await tx.doc(NestedCallDoc, runtime.taskId, KEY, null)).result;
				// A plain copy: a document's value ends with its transaction.
				const result: NestedToolExecutionResult | null =
					stored === undefined ? null : JSON.parse(JSON.stringify(stored));
				const { calls } = await tx.doc(CallsDoc, runtime.conversationId);
				const call = calls[runtime.taskId];
				delete calls[runtime.taskId];
				if (call?.moved === true && conversation !== undefined) {
					const { tool, what, args } = task.input;
					const endedAt = runtime.now();
					const seconds = Math.round((endedAt - task.state.checkpoint.startedAt) / 1000);
					const failed = result === null || result.isError;
					const text = resultText(result);
					const seed = { tool, what, input: inputOf(args), startedAt: call.startedAt };
					const job = await jobIn(tx, runtime.conversationId, String(runtime.taskId), seed);
					job.status = failed ? "failed" : "finished";
					job.endedAt = endedAt;
					job.output = tailOf(text.replace(SCRIPT_HEADER, ""));
					const name = nameOf(tool);
					await conversation.admit(tx, {
						...inputDraft(
							{ kind: "plugin", plugin: interruptPlugin.name, name },
							`${name} ${runtime.taskId} ${failed ? "failed" : "finished"} after ${seconds} s: ${what}\n\n${text}`,
							[],
							{ kind: JobEnded.kind, data: { job: runtime.taskId, what, failed, seconds } },
						),
						whenBusy: "steer",
						requestId: `${interruptPlugin.id("result")}:${runtime.taskId}`,
					});
				}
				return { status: "terminal", outcome: { status: "completed", result } };
			}, context);
		},
	},
	abort: (task, runtime, context) =>
		runtime.commit(async (tx) => {
			const { calls } = await tx.doc(CallsDoc, runtime.conversationId);
			const call = calls[runtime.taskId];
			delete calls[runtime.taskId];
			if (call?.moved === true) {
				const { tool, what, args } = task.input;
				const seed = { tool, what, input: inputOf(args), startedAt: call.startedAt };
				const job = await jobIn(tx, runtime.conversationId, String(runtime.taskId), seed);
				job.status = "stopped";
				job.endedAt = runtime.now();
				for (const each of job.calls) if (each.status === "running") each.status = "failed";
			}
			return { status: "terminal", outcome: { status: "aborted" } };
		}, context),
});

/** What code mode puts before a script's output, for the model: how it ended and its time, which a job says itself. */
const SCRIPT_HEADER = /^Script (?:completed|failed)\nWall time [\d.]+ seconds\nOutput:\n*/;

/** What the model reads of a stored result: its output, then its remarks (an exit code, where the full output is). */
function resultText(result: NestedToolExecutionResult | null): string {
	if (result === null) return "It ended without a result.";
	const value = result.structuredOutput;
	const items = Array.isArray(value) ? value : [value];
	const texts = items.flatMap((item) => {
		if (typeof item === "string") return [item];
		if (typeof item !== "object" || item === null || Array.isArray(item)) return [];
		if (item.type === "image") return ["(an image, left out)"];
		const text = item.type === "text" ? item.text : item.output; // a script's text, or a shell's output
		return typeof text === "string" ? [text] : [];
	});
	const remarks = result.diagnostics.map(({ severity, message }) => `[${severity}] ${message}`);
	return [...texts, ...remarks].filter((text) => text.trim() !== "").join("\n") || "(no output)";
}

// ---------------------------------------------------------------------------------------------------------------------
// The call the model made.

const LIST = "spacewrks__interrupt__list";
const STOP = "spacewrks__interrupt__stop";

/** What a command does first that says nothing about it: going to a folder, setting a variable, shell options. */
const PREPARES =
	/^\s*(?:cd\s+(?:"[^"]*"|'[^']*'|[^\s;&]+)|export\s+\w+=(?:"[^"]*"|'[^']*'|[^\s;&]*)|set\s+-\w+)\s*(?:&&|;|\n)/;

/** What `args` of a tool run, in a line: a script's opening comment or first line, a command without what prepares it. */
export function whatOf(args: { readonly [key: string]: unknown }): string {
	let source = [args.code, args.command].find((each) => typeof each === "string") ?? "";
	if (typeof args.command === "string") while (PREPARES.test(source)) source = source.replace(PREPARES, "");
	const lines = source.split("\n").map((line) => line.trim());
	const first = lines.find((line) => line !== "" && !line.startsWith("// @options")) ?? "";
	return first.replace(/^(\/\/|#)\s*/, "").slice(0, 200);
}

function inBackground(base: ToolRegistration): ToolRegistration {
	// Code mode is the model's alone; the runner's nested call needs it callable by a tool.
	const { callers: _callers, ...tool } = base;
	return {
		...tool,
		execute: async (args, api, context) => {
			// The runner's call, or a script's: it runs right here.
			if (api.caller === "tools") return runInner(base, args as never, api, context);
			// A subagent's own calls are left as they are: nobody interrupts it.
			if (!(await topLevel(api, context))) return base.execute(args, api, context);
			const key = passingKey(api.conversationId, api.callId);
			const passing: Passing = { api, ending: undefined, log: new JobLog(), job: undefined, follow: undefined };
			passings.set(key, passing);
			let moved = false;
			try {
				const runner = await api.createTask(
					Runner,
					{
						callId: api.callId,
						parent: api.taskId,
						tool: base.name,
						args: args as RunnerInput["args"],
						what: whatOf(args as RunnerInput["args"]),
					},
					{ key: KEY, ownership: { kind: "conversation" }, background: true },
					context,
				);
				const ended = await Promise.race([api.waitForTask(runner, context), untilMoved(api, runner, context)]);
				if (ended !== "moved") {
					const { ending } = passing;
					if (ending?.kind === "threw") throw ending.error;
					const { outcome } = ended.state;
					// Its spend is counted under the runner's call already.
					if (ending !== undefined) return { ...ending.result, usage: undefined };
					// A restart in between: from what is stored.
					return stored("result" in outcome ? (outcome.result ?? null) : null, base);
				}
				moved = true;
				passing.job = String(runner);
				passing.follow?.();
				const text =
					`Still running, now in the background as ${runner}: a person interrupted, so answer them now. ` +
					"Its result reaches you as a message once it ends: don't wait for it and don't run it again. " +
					`From a script, \`await tools.${LIST}({})\` says how long it has run and its output so far, and ` +
					`\`await tools.${STOP}({ id: ${runner} })\` stops it.`;
				return answer(text, base);
			} finally {
				passing.api = undefined;
				if (!moved || passing.ending !== undefined) passings.delete(key);
			}
		},
	};
}

/** `text` as the answer of a call of `base`: a shell also declares a value for scripts, which a model's call ignores. */
function answer(text: string, base: ToolRegistration): ToolExecutionResult {
	return {
		output: [{ type: "text", text }],
		...(base.structuredOutputSchema === undefined
			? {}
			: { structuredOutput: { output: text, truncated: false, exitCode: 0 } }),
	};
}

function stored(result: NestedToolExecutionResult | null, base: ToolRegistration): ToolExecutionResult {
	const answered = answer(resultText(result), base);
	return {
		...answered,
		...(result?.details === undefined ? {} : { details: result.details }),
		...(result === null || result.isError ? { isError: true } : {}),
	};
}

/** Resolves once the call of `runner` is moved to the background; a wait cut off with the call never resolves. */
async function untilMoved(api: ToolExecutionApi, runner: TaskId, context: Context): Promise<"moved"> {
	// Made when the conversation has none yet: a watch needs it there.
	await api.commit(async (tx) => void (await tx.doc(CallsDoc, api.conversationId)), context);
	const watch = await api.watchDoc(CallsDoc, api.conversationId, context);
	const isMoved = () => watch?.value.calls[runner]?.moved === true;
	return new Promise((resolve) => {
		const check = () => {
			if (!isMoved()) return;
			resolve("moved");
			void watch?.stop();
		};
		watch?.start(async () => check());
		check();
	});
}

// ---------------------------------------------------------------------------------------------------------------------
// The extension.

const Running = obj({
	id: described(num(), `What ${STOP} takes.`),
	tool: str(),
	what: described(str(), "The script's or command's first line."),
	seconds: described(num(), "How long it has run."),
	now: described(str(), "What it is at: a script's newest call, a command's last line."),
	output: described(str(), "The end of its output so far; empty for a script, which gives its output at its end."),
});

/**
 * The extensions of every conversation of the session, over its open harness: the background itself, and the agent's
 * tools for what is in it.
 */
export function backgroundExtensions(harness: () => OpenHarness | undefined): readonly Extension[] {
	const background = defineExtension({
		name: interruptPlugin.id("background"),
		tasks: [Runner],
		wraps: TOOLS.map((name) => wrapTool({ name } as ToolRegistration, inBackground)),
		hooks: [
			hook(ToolTask, {
				// Stop, while the call still waits: its runner stops with it.
				afterTool: async (call, result, api, context) => {
					if (call.parent !== undefined || !TOOLS.some((name) => name === call.name)) return undefined;
					if (!result.diagnostics?.some(({ code }) => code === "aborted" || code === "abandoned"))
						return undefined;
					const calls = (await api.snapshot(CallsDoc, api.conversationId, context))?.calls ?? {};
					for (const [id, { callId, moved }] of Object.entries(calls)) {
						if (callId === call.id && moved !== true) await harness()?.durable.abortTask(taskOf(id), context);
					}
					return undefined;
				},
			}),
		],
	});
	const tools = defineExtension({
		name: interruptPlugin.id("tools"),
		namespace: {
			name: "spacewrks__interrupt",
			description: "Scripts and commands an interrupt moved to the background: how long each has run, stop one.",
		},
		tools: [
			defineTool({
				name: LIST,
				scope: "main",
				description: "Lists the scripts and commands an interrupt moved to the background that still run.",
				parameters: obj({}),
				structuredOutputSchema: obj({ running: arr(Running) }),
				execute: async (_args, api, context) => {
					const calls = (await api.snapshot(CallsDoc, api.conversationId, context))?.calls ?? {};
					const running = Object.entries(calls).flatMap(([id, call]) => {
						const { callId, tool, what, startedAt, moved } = call;
						return moved === true
							? [
									{
										id: Number(id),
										tool,
										what,
										seconds: Math.round((api.now() - startedAt) / 1000),
										output: passings.get(passingKey(api.conversationId, callId))?.log.output ?? "",
										now: call.now ?? "",
									},
								]
							: [];
					});
					return { structuredOutput: { running } };
				},
			}),
			defineTool({
				name: STOP,
				scope: "main",
				description: "Stops a script or command that runs in the background, by its `id`; it sends no result then.",
				parameters: obj({ id: num() }),
				structuredOutputSchema: obj({ stopped: num() }),
				execute: async ({ id }, api, context) => {
					// The list is the trust boundary: `abortTask` takes any task of the session.
					const calls = (await api.snapshot(CallsDoc, api.conversationId, context))?.calls ?? {};
					if (calls[id]?.moved !== true) throw invalid("args", `nothing runs in the background as ${id}`);
					const { durable } = harness()!;
					await durable.abortTask(taskOf(String(id)), context);
					await durable.waitForTask(taskOf(String(id)), context);
					return { structuredOutput: { stopped: id } };
				},
			}),
		],
	});
	return [background, tools];
}

/** The task id a key of `CallsDoc` is: written there by the task itself. */
const taskOf = (key: string) => Number(key) as TaskId;
