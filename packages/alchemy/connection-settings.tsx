// The connection's Settings part: where it stands, the sign-in form, the master keys Alchemy's providers read, the
// service keys apps read, the deployed stacks with their protection, and the run history with each run's cleaned log on
// demand. A secret typed here is sent once and dropped from the page when the server took it. No secret output, log line
// or key value ever reaches the page: what is shown was cleaned and redacted before it was stored.
import { Button, Card, Chip, Field, Form, Heading, Input, Stack, Text } from "@earendil-works/elanor-react";
import { ErrorLine, type ThingSettingsProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { type ConnectionKind, DEFAULT_PROJECT, type RunSummary, type StackSummary } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = ["status", "project", "keys", "serviceKeys", "problem", "stacks", "runs"] as const;

type Props = ThingSettingsProps<typeof ConnectionKind, typeof SETTINGS_READ>;

export function ConnectionSettings({ held, readOnly }: Props) {
	const { status, project, keys, serviceKeys, problem, stacks, runs } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const { t } = useMessages(messages);
	const checking = useAction(held);
	const [replacing, setReplacing] = useState(false);
	const signIn = edit !== undefined && (status === "unconnected" || replacing);
	const connected = status !== "unconnected";
	return (
		<Stack align="stretch" gap="medium">
			<Text data-alchemy-status={status}>
				{status === "unconnected" ? t("unconnected") : `${t(status)}: ${project}`}
			</Text>
			<ErrorLine text={status === "failed" ? t(reasonOf(problem)) : undefined} />
			{signIn ? (
				<SignIn held={held} onDone={() => setReplacing(false)} project={project || DEFAULT_PROJECT} />
			) : null}
			{edit !== undefined && connected ? (
				<Stack direction="row" gap="small">
					<Button
						data-alchemy-check
						hierarchy="secondary"
						onClick={() => void checking.run((ctx) => edit.check({}, ctx))}
						pending={checking.pending}
					>
						{t("check")}
					</Button>
					<Button data-alchemy-replace hierarchy="tertiary" onClick={() => setReplacing(!replacing)}>
						{t(replacing ? "cancel" : "reconnect")}
					</Button>
				</Stack>
			) : null}
			<ErrorLine text={checking.error} />
			{connected ? <MasterKeys held={held} names={keys} readOnly={readOnly} /> : null}
			{connected ? <ServiceKeys held={held} names={serviceKeys} readOnly={readOnly} /> : null}
			{connected ? <Stacks held={held} readOnly={readOnly} stacks={stacks} /> : null}
			{connected ? <Runs held={held} runs={runs} /> : null}
		</Stack>
	);
}

/** The sign-in: the project and the machine identity's client ID and secret. */
function SignIn({ held, project, onDone }: Pick<Props, "held"> & { project: string; onDone: () => void }) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [draft, setDraft] = useState({ project, clientId: "", clientSecret: "" });
	const ready = Object.values(draft).every((text) => text.trim() !== "");
	const save = async () => {
		const edit = held.can.edit;
		if (edit === undefined || !ready) return;
		const result = await action.run((ctx) => edit.connect({ ...draft, project: draft.project.trim() }, ctx));
		if (result.kind !== "done") return;
		setDraft({ project, clientId: "", clientSecret: "" });
		onDone();
	};
	return (
		<Form aria-label={t("connect")} onFormSubmit={() => void save()}>
			<Stack align="stretch" gap="small">
				<TextField
					label={t("project")}
					onChange={(text) => setDraft((now) => ({ ...now, project: text }))}
					value={draft.project}
				/>
				<TextField
					label={t("clientId")}
					onChange={(text) => setDraft((now) => ({ ...now, clientId: text }))}
					value={draft.clientId}
				/>
				<TextField
					label={t("clientSecret")}
					onChange={(text) => setDraft((now) => ({ ...now, clientSecret: text }))}
					secret
					value={draft.clientSecret}
				/>
				<ErrorLine text={action.error} />
				<Button data-alchemy-connect disabled={!ready} pending={action.pending} type="submit">
					{t("connect")}
				</Button>
			</Stack>
		</Form>
	);
}

/** The master keys' names at `/` in Infisical, and a form to add or replace one. */
function MasterKeys({ held, names, readOnly }: Pick<Props, "held" | "readOnly"> & { names: readonly string[] }) {
	const { t } = useMessages(messages);
	const edit = readOnly ? undefined : held.can.edit;
	return (
		<Stack align="stretch" gap="small">
			<Heading level={3} size={5}>
				{t("keys")}
			</Heading>
			{names.length === 0 ? <Text>{t("noKeys")}</Text> : null}
			{names.map((name) => (
				<Text data-alchemy-key={name} key={name}>
					{name}
				</Text>
			))}
			{edit === undefined ? null : <SaveKey held={held} />}
		</Stack>
	);
}

/** Adds a master key, or replaces the one of that name. */
function SaveKey({ held }: Pick<Props, "held">) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [name, setName] = useState("");
	const [value, setValue] = useState("");
	const ready = name.trim() !== "" && value.trim() !== "";
	const save = async () => {
		const edit = held.can.edit;
		if (edit === undefined || !ready) return;
		const result = await action.run((ctx) => edit.setKey({ name: name.trim().toUpperCase(), value }, ctx));
		if (result.kind !== "done") return;
		setName("");
		setValue("");
	};
	return (
		<Form aria-label={t("saveKey")} onFormSubmit={() => void save()}>
			<Stack align="stretch" gap="small">
				<TextField label={t("keyName")} onChange={setName} placeholder="BOAT_API_KEY" value={name} />
				<TextField hint={t("keyHint")} label={t("keyValue")} onChange={setValue} secret value={value} />
				<ErrorLine text={action.error} />
				<Button
					data-alchemy-save-key
					disabled={!ready}
					hierarchy="secondary"
					pending={action.pending}
					type="submit"
				>
					{t("saveKey")}
				</Button>
			</Stack>
		</Form>
	);
}

/** The app service keys' names at `/services` in Infisical, and a form to add or replace one. */
function ServiceKeys({ held, names, readOnly }: Pick<Props, "held" | "readOnly"> & { names: readonly string[] }) {
	const { t } = useMessages(messages);
	const edit = readOnly ? undefined : held.can.edit;
	return (
		<Stack align="stretch" gap="small">
			<Heading level={3} size={5}>
				{t("serviceKeys")}
			</Heading>
			{names.length === 0 ? <Text>{t("noServiceKeys")}</Text> : null}
			{names.map((name) => (
				<Text data-alchemy-service-key={name} key={name}>
					{name}
				</Text>
			))}
			{edit === undefined ? null : <SaveServiceKey held={held} />}
		</Stack>
	);
}

/** Adds a service key an app's stack reads with `Config.Redacted`, or replaces the one of that name. */
function SaveServiceKey({ held }: Pick<Props, "held">) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [name, setName] = useState("");
	const [value, setValue] = useState("");
	const ready = name.trim() !== "" && value.trim() !== "";
	const save = async () => {
		const edit = held.can.edit;
		if (edit === undefined || !ready) return;
		const result = await action.run((ctx) => edit.setServiceKey({ name: name.trim().toUpperCase(), value }, ctx));
		if (result.kind !== "done") return;
		// The server has it: the page drops it at once, so the secret never lingers in an input or the DOM.
		setName("");
		setValue("");
	};
	return (
		<Form aria-label={t("saveServiceKey")} onFormSubmit={() => void save()}>
			<Stack align="stretch" gap="small">
				<TextField label={t("keyName")} onChange={setName} placeholder="OPENAI_API_KEY" value={name} />
				<TextField hint={t("serviceKeyHint")} label={t("keyValue")} onChange={setValue} secret value={value} />
				<ErrorLine text={action.error} />
				<Button
					data-alchemy-save-service-key
					disabled={!ready}
					hierarchy="secondary"
					pending={action.pending}
					type="submit"
				>
					{t("saveServiceKey")}
				</Button>
			</Stack>
		</Form>
	);
}

/** Every deployed stack+stage with its public outputs and its protection mark. */
function Stacks({ held, readOnly, stacks }: Pick<Props, "held" | "readOnly"> & { stacks: readonly StackSummary[] }) {
	const { t } = useMessages(messages);
	return (
		<Stack align="stretch" gap="small">
			<Heading level={3} size={5}>
				{t("stacks")}
			</Heading>
			{stacks.length === 0 ? <Text>{t("noStacks")}</Text> : null}
			{stacks.map((stack) => (
				<StackRow held={held} key={`${stack.stack}:${stack.stage}`} readOnly={readOnly} stack={stack} />
			))}
		</Stack>
	);
}

/** One deployed stack: where it lives, what it made, what it publishes, and a way to protect it. */
function StackRow({ held, readOnly, stack }: Pick<Props, "held" | "readOnly"> & { stack: StackSummary }) {
	const { t } = useMessages(messages);
	const protect = readOnly ? undefined : held.can.protect;
	const action = useAction(held);
	const outputs = outputsOf(stack.outputs);
	const at = `${stack.stack}:${stack.stage}`;
	return (
		<Card data-alchemy-protected={String(stack.protected)} data-alchemy-stack={at}>
			<Stack align="stretch" gap="xSmall">
				<Stack align="center" direction="row" gap="small" wrap="wrap">
					<Text>{`${stack.stack} · ${stack.stage}`}</Text>
					<Chip.Root semantic={stack.protected ? "warning" : "neutral"} variant="soft">
						<Chip.Label>{t(stack.protected ? "protectedLabel" : "unprotectedLabel")}</Chip.Label>
					</Chip.Root>
				</Stack>
				<Text>{`${stack.folder} · ${stack.config}`}</Text>
				{stack.resources.length === 0 ? null : (
					<Text>
						{`${stack.resources.length}: ${stack.resources
							.map((resource) => `${resource.logicalId} (${resource.resourceType})`)
							.join(", ")}`}
					</Text>
				)}
				{outputs.length === 0 ? null : (
					<Stack align="stretch" gap="xxSmall">
						{outputs.map(([name, value]) => (
							<Text key={name}>{`${name}: ${value}`}</Text>
						))}
					</Stack>
				)}
				{protect === undefined ? null : (
					<Button
						data-alchemy-toggle-protect={at}
						hierarchy="secondary"
						onClick={() =>
							void action.run((ctx) =>
								protect.setProtected(
									{ stack: stack.stack, stage: stack.stage, protected: !stack.protected },
									ctx,
								),
							)
						}
						pending={action.pending}
					>
						{t(stack.protected ? "unprotectAction" : "protectAction")}
					</Button>
				)}
				<ErrorLine text={action.error} />
			</Stack>
		</Card>
	);
}

/** Every run, newest first, each with its cleaned log behind a toggle. */
function Runs({ held, runs }: Pick<Props, "held"> & { runs: readonly RunSummary[] }) {
	const { t } = useMessages(messages);
	return (
		<Stack align="stretch" gap="small">
			<Heading level={3} size={5}>
				{t("runs")}
			</Heading>
			{runs.length === 0 ? <Text>{t("noRuns")}</Text> : null}
			{runs.map((run) => (
				<RunRow held={held} key={run.id} run={run} />
			))}
		</Stack>
	);
}

/** One run: what it ran, on what, who ran it and when, how it went, and its log once asked for. */
function RunRow({ held, run }: Pick<Props, "held"> & { run: RunSummary }) {
	const { t } = useMessages(messages);
	const read = held.can.read;
	const action = useAction(held);
	const [log, setLog] = useState<string | undefined>(undefined);
	const toggle = async () => {
		if (log !== undefined) {
			setLog(undefined);
			return;
		}
		if (read === undefined) return;
		const result = await action.run((ctx) => read.readRun({ id: run.id }, ctx));
		if (result.kind !== "done") return;
		setLog(result.value.log);
	};
	return (
		<Card data-alchemy-run={run.id} data-alchemy-run-status={run.status}>
			<Stack align="stretch" gap="xSmall">
				<Stack align="center" direction="row" gap="small" wrap="wrap">
					<Text>{`${run.command} · ${run.stack} · ${run.stage}`}</Text>
					<Text>{run.status}</Text>
				</Stack>
				<Text>{`${run.who} · ${formatTime(run.startedAt)}`}</Text>
				{run.summary === "" ? null : <Text>{run.summary}</Text>}
				{run.error === "" ? null : <ErrorLine text={run.error} />}
				{read === undefined ? null : (
					<Button
						data-alchemy-run-log-toggle={run.id}
						hierarchy="tertiary"
						onClick={() => void toggle()}
						pending={action.pending}
					>
						{t(log === undefined ? "showLog" : "hideLog")}
					</Button>
				)}
				<ErrorLine text={action.error} />
				{log === undefined ? null : (
					<pre data-alchemy-run-log={run.id} style={{ fontFamily: "monospace", whiteSpace: "pre-wrap" }}>
						{log}
					</pre>
				)}
			</Stack>
		</Card>
	);
}

/** One labelled field; `secret` hides what is typed. */
function TextField(props: {
	readonly label: string;
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly hint?: string;
	readonly placeholder?: string;
	readonly secret?: boolean;
}) {
	return (
		<Field.Root>
			<Field.Label>{props.label}</Field.Label>
			<Input
				autoComplete="off"
				onValueChange={props.onChange}
				placeholder={props.placeholder}
				spellCheck={props.secret === true ? false : undefined}
				type={props.secret === true ? "password" : "text"}
				value={props.value}
			/>
			{props.hint === undefined ? null : <Field.Description>{props.hint}</Field.Description>}
		</Field.Root>
	);
}

/** A moment as a person reads it, in their own language and zone. */
function formatTime(at: number): string {
	const moment = new Date(at);
	return Number.isNaN(moment.getTime()) ? "" : moment.toLocaleString();
}

/** A stack's public outputs as name and text; a secret output reads `"<redacted>"` already. */
function outputsOf(json: string): [string, string][] {
	try {
		const parsed: unknown = JSON.parse(json);
		if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return [];
		return Object.entries(parsed as Record<string, unknown>).map(([name, value]) => [name, outputText(value)]);
	} catch {
		return [];
	}
}

/** An output value as text: a string as it is, anything else as its JSON. */
function outputText(value: unknown): string {
	return typeof value === "string" ? value : JSON.stringify(value);
}

/** The message of a kept problem; one a newer version wrote reads as `unreachable`. */
function reasonOf(problem: string): "badSignIn" | "noAccess" | "unreachable" {
	return problem === "badSignIn" || problem === "noAccess" ? problem : "unreachable";
}
