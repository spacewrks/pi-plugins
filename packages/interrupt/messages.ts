// The plugin's texts people read.

import { interruptPlugin } from "./plugin.ts";

/** A length of time as a clock shows it: "0:07", "12:08", "1:02:03". */
function clock(seconds: number): string {
	const two = (value: number) => String(value).padStart(2, "0");
	const minutes = Math.floor(seconds / 60);
	const rest = two(seconds % 60);
	return minutes < 60 ? `${minutes}:${rest}` : `${Math.floor(minutes / 60)}:${two(minutes % 60)}:${rest}`;
}

const count = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`);

export const messages = interruptPlugin.messages({
	en: {
		interrupt: "Interrupt",
		interruptKeys: (keys: string) => `Interrupt (${keys})`,
		command: "Send as an interrupt",

		mode: (mode: string) => `While Pi works, Enter sends as: ${mode}`,
		modeTitle: "While Pi works, Enter…",
		queue: "Queue",
		queueHint: "Pi reads it when it's done",
		steer: "Steer",
		steerHint: "Pi reads it after the current step",
		interruptHint: "Pi reads it now; scripts keep running in the background",

		background: "In background",
		scripts: (n: number) => count(n, "script"),
		commands: (n: number) => count(n, "command"),
		clock,
		step: (n: number) => `step ${n}`,

		running: "Running in background",
		finished: "Finished",
		failed: "Failed",
		stopped: "Stopped",
		endedIn: (what: string, failed: boolean, seconds: number) =>
			`${what} ${failed ? "failed after" : "finished in"} ${clock(seconds)}`,

		stop: "Stop",
		stopJob: (what: string) => `Stop ${what}`,
		openJob: (what: string) => `Show ${what}`,
		script: "Script",
		shellCommand: "Command",
		output: "Output",
		noOutput: "No output yet",
		noOutputEnded: "No output",
		earlier: (n: number) => `${count(n, "earlier step")} not shown`,
		noJob: "This isn't here any more.",
		loading: "Loading…",
	},
});
