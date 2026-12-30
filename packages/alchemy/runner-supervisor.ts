// Detached supervisor script for one Alchemy run (`plan`, `deploy`, or `destroy`).
// Written to `<runDir>/supervisor.mjs` (containing zero secrets) and spawned with `detached: true` so in-flight runs
// survive plugin reloads, plugin folder replacements, and Pi restarts. Secrets arrive only over stdin (closed
// immediately), an isolated temp HOME is created and deleted on exit, every byte of stdout/stderr passes through a
// chunk-boundary-safe streaming redactor before touching disk, and `result.json` is written atomically at exit.

import type { PlannedChange } from "./contract.ts";

/** Standalone Node 26 ESM supervisor script (zero external imports, zero secrets). */
export const SUPERVISOR_SCRIPT = `
import { spawn } from "node:child_process";
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PLACEHOLDER = "[REDACTED]";
const LOG_MAX_CHARS = 200_000;
const VALID_ACTIONS = new Set(["create", "update", "adopted", "replace", "delete", "orphaned", "noop"]);

function buildNeedles(values) {
	const set = new Set();
	for (const raw of values) {
		if (!raw || raw.length === 0) continue;
		set.add(raw);
		if (raw.length >= 4) {
			const urlEncoded = encodeURIComponent(raw);
			if (urlEncoded !== raw) set.add(urlEncoded);
			const jsonEscaped = JSON.stringify(raw).slice(1, -1);
			if (jsonEscaped !== raw) set.add(jsonEscaped);
		}
	}
	return [...set].sort((a, b) => b.length - a.length);
}

function redactText(text, needles) {
	if (text.length === 0 || needles.length === 0) return text;
	let out = text;
	for (const needle of needles) {
		if (out.includes(needle)) out = out.replaceAll(needle, PLACEHOLDER);
	}
	return out;
}

class StreamRedactor {
	#needles;
	#tail;
	#pending = "";
	constructor(values) {
		this.#needles = buildNeedles(values);
		this.#tail = this.#needles.length === 0 ? 0 : this.#needles[0].length - 1;
	}
	push(chunk) {
		if (chunk.length === 0) return "";
		if (this.#needles.length === 0) return chunk;
		this.#pending = redactText(this.#pending + chunk, this.#needles);
		if (this.#pending.length <= this.#tail) return "";
		const cut = this.#pending.length - this.#tail;
		const ready = this.#pending.slice(0, cut);
		this.#pending = this.#pending.slice(cut);
		return ready;
	}
	flush() {
		const out = redactText(this.#pending, this.#needles);
		this.#pending = "";
		return out;
	}
}

async function readStdin() {
	const chunks = [];
	for await (const chunk of process.stdin) {
		chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

function execRedacted(bin, args, cwd, env, secretValues, onLogLine) {
	return new Promise((resolve) => {
		const child = spawn(bin, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
		const outRedactor = new StreamRedactor(secretValues);
		const errRedactor = new StreamRedactor(secretValues);
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk) => {
			const clean = outRedactor.push(chunk);
			if (clean.length > 0) {
				stdout += clean;
				if (onLogLine) onLogLine(clean);
			}
		});
		child.stderr.on("data", (chunk) => {
			const clean = errRedactor.push(chunk);
			if (clean.length > 0) {
				stderr += clean;
				if (onLogLine) onLogLine(clean);
			}
		});
		child.on("error", (err) => {
			const clean = redactText(err.message, buildNeedles(secretValues));
			stderr += clean + "\\n";
			if (onLogLine) onLogLine(clean + "\\n");
			resolve({ exitCode: 1, signal: null, stdout, stderr });
		});
		child.on("close", (code, sig) => {
			const outTail = outRedactor.flush();
			if (outTail.length > 0) {
				stdout += outTail;
				if (onLogLine) onLogLine(outTail);
			}
			const errTail = errRedactor.flush();
			if (errTail.length > 0) {
				stderr += errTail;
				if (onLogLine) onLogLine(errTail);
			}
			resolve({ exitCode: code, signal: sig, stdout, stderr });
		});
	});
}

function parseJsonLog(text) {
	const changesMap = new Map();
	const formattedLines = [];
	const errors = [];
	let stackFromEvents = "";
	for (const rawLine of text.split(/\\r?\\n/)) {
		const line = rawLine.trim();
		if (line.length === 0) continue;
		if (!line.startsWith("{")) {
			formattedLines.push(rawLine);
			continue;
		}
		let parsed;
		try {
			parsed = JSON.parse(line);
		} catch {
			formattedLines.push(rawLine);
			continue;
		}
		const kind = parsed.kind;
		const data = parsed.data;
		if (kind === "event" && data && typeof data === "object") {
			const type = data.type;
			if (type === "stack.info" && typeof data.stack === "string" && data.stack.length > 0) {
				stackFromEvents = data.stack;
				continue;
			}
			if (type === "plan.resource.completed") {
				const fqn = String(data.fqn ?? "");
				const logicalId = String(data.logicalId ?? fqn);
				const resourceType = String(data.resourceType ?? "");
				const action = String(data.action ?? "noop");
				if (fqn !== "" && VALID_ACTIONS.has(action)) {
					changesMap.set(fqn, { fqn, logicalId, resourceType, action });
					formattedLines.push("[plan] " + action + " " + fqn + " (" + resourceType + ")");
				}
				continue;
			}
			if (type === "apply.resource.status") {
				const fqn = String(data.fqn ?? "");
				const status = String(data.status ?? "");
				const resourceType = String(data.resourceType ?? "");
				const message = typeof data.message === "string" ? ": " + data.message : "";
				formattedLines.push("[apply] " + status + " " + fqn + " (" + resourceType + ")" + message);
				if (status === "fail" && typeof data.message === "string") errors.push(fqn + ": " + data.message);
				continue;
			}
			if (type === "apply.resource.note") {
				const fqn = String(data.fqn ?? "");
				const message = String(data.message ?? "");
				if (message.length > 0) formattedLines.push("[note] " + fqn + ": " + message);
				continue;
			}
			if (type === "plan.phase" && typeof data.phase === "string") {
				formattedLines.push("[phase] " + data.phase);
				continue;
			}
			if (type === "state.bootstrap.started" || type === "state.bootstrap.completed") {
				formattedLines.push("[state] " + type + " (" + String(data.store ?? "") + ")");
				continue;
			}
			continue;
		}
		if (kind === "log" && data && typeof data === "object") {
			const msg = typeof data.message === "string" ? data.message : "";
			const cause = typeof data.cause === "string" ? data.cause : "";
			if (msg.length > 0) formattedLines.push(msg);
			if (cause.length > 0) {
				formattedLines.push(cause);
				if (parsed.level === "error" || parsed.level === "fatal") errors.push(cause);
			}
			continue;
		}
		if (kind === "output" && data && typeof data === "object") {
			if (typeof data.text === "string" && data.text.length > 0) formattedLines.push(data.text);
			continue;
		}
		formattedLines.push(rawLine);
	}
	return { changes: [...changesMap.values()], formattedLines, errors, stackFromEvents };
}

function summarizeChanges(changes) {
	let created = 0, updated = 0, replaced = 0, deleted = 0;
	for (const c of changes) {
		if (c.action === "create" || c.action === "adopted") created++;
		else if (c.action === "update") updated++;
		else if (c.action === "replace") replaced++;
		else if (c.action === "delete" || c.action === "orphaned") deleted++;
	}
	const parts = [];
	if (created > 0) parts.push("+" + created + " create");
	if (updated > 0) parts.push("~" + updated + " update");
	if (replaced > 0) parts.push("±" + replaced + " replace");
	if (deleted > 0) parts.push("-" + deleted + " delete");
	return parts.length === 0 ? "No changes" : parts.join(", ");
}

function sanitizePublicOutputs(value, prefix = "", secretPaths = []) {
	if (Array.isArray(value)) {
		const clean = value.map((item, idx) => sanitizePublicOutputs(item, prefix + "[" + idx + "]", secretPaths).clean);
		return { clean, secretPaths };
	}
	if (value !== null && typeof value === "object") {
		const keys = Object.keys(value);
		if (keys.length === 1 && keys[0] === "__redacted__") {
			if (prefix !== "") secretPaths.push(prefix);
			return { clean: "<redacted>", secretPaths };
		}
		const out = {};
		for (const [k, v] of Object.entries(value)) {
			const nextPath = prefix === "" ? k : prefix + "." + k;
			out[k] = sanitizePublicOutputs(v, nextPath, secretPaths).clean;
		}
		return { clean: out, secretPaths };
	}
	return { clean: value, secretPaths };
}

function capLog(text) {
	if (text.length <= LOG_MAX_CHARS) return text;
	const omitted = text.length - LOG_MAX_CHARS;
	return "... (" + omitted + " characters omitted) ...\\n" + text.slice(text.length - LOG_MAX_CHARS);
}

function extractJsonPayload(text) {
	const trimmed = text.trim();
	if (trimmed.length === 0) return undefined;
	try { return JSON.parse(trimmed); } catch {}
	const lines = trimmed.split(/\\r?\\n/);
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i].trim();
		if (line.startsWith("{") || line.startsWith("[")) {
			try { return JSON.parse(lines.slice(i).join("\\n")); } catch {}
		}
	}
	return undefined;
}

async function main() {
	const raw = await readStdin();
	const payload = JSON.parse(raw);
	const tempHome = mkdtempSync(join(tmpdir(), "pi-alchemy-home-"));
	const logFile = join(payload.runDir, "log.txt");
	const needles = buildNeedles(payload.secretValues);

	try {
		const env = {
			...payload.env,
			HOME: tempHome,
			USERPROFILE: tempHome,
			XDG_CONFIG_HOME: join(tempHome, ".config"),
			XDG_CACHE_HOME: join(tempHome, ".cache"),
		};

		const args = [payload.command, "--stage", payload.stage, "--no-input", "--log-format", "json"];
		if (payload.config !== "alchemy.run.ts") args.push("--config", payload.config);
		if (payload.command === "deploy" || payload.command === "destroy") args.push("--yes");

		const run = await execRedacted(payload.alchemyBin, args, payload.folder, env, payload.secretValues, (chunk) => {
			try { appendFileSync(logFile, chunk, "utf8"); } catch {}
		});

		const parsedOut = parseJsonLog(run.stdout);
		const parsedErr = parseJsonLog(run.stderr);
		const changes = [...parsedOut.changes, ...parsedErr.changes];
		const stack = parsedOut.stackFromEvents || parsedErr.stackFromEvents || payload.stackHint;
		const logLines = [...parsedOut.formattedLines, ...parsedErr.formattedLines];
		const fullLog = capLog(redactText(logLines.join("\\n").trim(), needles));

		const succeeded = run.exitCode === 0 && run.signal === null;
		let outputs = "{}";
		let secretOutputs = [];
		const resources = [];
		for (const c of changes) {
			if (c.action !== "delete" && c.action !== "orphaned") {
				resources.push({ fqn: c.fqn, logicalId: c.logicalId, resourceType: c.resourceType });
			}
		}

		if (succeeded && payload.command === "deploy" && stack !== "") {
			const stateArgs = ["state", "read", stack + "/" + payload.stage + "/output", "--no-input", "--log-level", "none"];
			if (payload.config !== "alchemy.run.ts") stateArgs.push("--config", payload.config);
			const stateRead = await execRedacted(payload.alchemyBin, stateArgs, payload.folder, env, payload.secretValues);
			if (stateRead.exitCode === 0 && stateRead.stdout.trim().length > 0) {
				const parsed = extractJsonPayload(stateRead.stdout);
				if (parsed !== undefined) {
					const sanitized = sanitizePublicOutputs(parsed);
					outputs = redactText(JSON.stringify(sanitized.clean), needles);
					secretOutputs = sanitized.secretPaths.sort();
				}
			}
		}

		let errorText = "";
		if (!succeeded) {
			const rawErr =
				parsedErr.errors[0] ??
				parsedOut.errors[0] ??
				run.stderr.split(/\\r?\\n/).map((l) => l.trim()).find((l) => l.length > 0) ??
				("alchemy " + payload.command + " exited with code " + String(run.exitCode ?? "null") + (run.signal ? " (" + run.signal + ")" : ""));
			errorText = redactText(rawErr.slice(0, 2000), needles);
		}

		const result = {
			exitCode: run.exitCode,
			signal: run.signal,
			finishedAt: Date.now(),
			stack,
			summary: summarizeChanges(changes),
			changes,
			resources,
			outputs,
			secretOutputs,
			log: fullLog,
			error: errorText,
		};

		const tmpResult = join(payload.runDir, "result.json.tmp");
		const finalResult = join(payload.runDir, "result.json");
		writeFileSync(tmpResult, JSON.stringify(result), { encoding: "utf8", mode: 0o600 });
		renameSync(tmpResult, finalResult);
	} finally {
		try { rmSync(tempHome, { recursive: true, force: true }); } catch {}
	}
}

void main();
`;

/** Formats a concise summary like `"+1 create, ~1 update"` or `"No changes"`. */
export function summarizeChanges(changes: readonly PlannedChange[]): string {
	let created = 0;
	let updated = 0;
	let replaced = 0;
	let deleted = 0;
	for (const c of changes) {
		if (c.action === "create" || c.action === "adopted") created++;
		else if (c.action === "update") updated++;
		else if (c.action === "replace") replaced++;
		else if (c.action === "delete" || c.action === "orphaned") deleted++;
	}
	const parts: string[] = [];
	if (created > 0) parts.push(`+${created} create`);
	if (updated > 0) parts.push(`~${updated} update`);
	if (replaced > 0) parts.push(`±${replaced} replace`);
	if (deleted > 0) parts.push(`-${deleted} delete`);
	return parts.length === 0 ? "No changes" : parts.join(", ");
}
