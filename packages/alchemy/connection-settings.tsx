// The connection's Settings part, in the settings rows every Pi page draws: what Alchemy is for, the Infisical
// connection, the cloud providers with a key saved and the ones a press adds, the app secrets, the deployed stacks with
// their protection, and the run history with each run's cleaned log on demand. Forms open in a row's sheet, never on the
// page. A secret typed here is sent once and dropped from the page when the server took it. No secret output, log line
// or key value ever reaches the page: what is shown was cleaned and redacted before it was stored.
import { Button, Chip, CodeSnippet, Field, Form, Input, Link, Stack } from "@earendil-works/elanor-react";
import type { Context } from "@earendil-works/pi-roam/v1";
import {
	ActionRow,
	AddIcon,
	BoltIcon,
	CloudIcon,
	ErrorLine,
	KeyIcon,
	LogoutIcon,
	RefreshIcon,
	RowHeading,
	RowList,
	RowNote,
	RowSheet,
	type ThingSettingsProps,
	useAction,
	useMessages,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { type CSSProperties, type ReactNode, useState } from "react";
import { type ConnectionKind, DEFAULT_PROJECT, type RunSummary, type StackSummary } from "./contract.ts";
import { messages } from "./messages.ts";
import { fieldsOf, isPlain, PROVIDERS, type Provider, sortKeys } from "./providers-catalog.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = ["status", "project", "keys", "serviceKeys", "problem", "stacks", "runs"] as const;

type Props = ThingSettingsProps<typeof ConnectionKind, typeof SETTINGS_READ>;

/** How many providers the sign-in names before "any other". */
const NAMED_PROVIDERS = 8;
/** How many of a stack's resources its row names. */
const SHOWN_RESOURCES = 6;
/** How many runs show before the rest is asked for. */
const SHOWN_RUNS = 5;
/** What the server takes as a key's name (`KeyName`). */
const KEY_NAME = /^[A-Z][A-Z0-9_]*$/;

/** The part's own styles, in Elanor's tokens: what the settings rows don't draw. */
const styles = {
	/** Content on the rows' inset. */
	inset: {
		paddingInline: "var(--semantic-dimension-space-padding-small)",
		paddingBlock: "var(--semantic-dimension-space-padding-x-small)",
	},
	/** A row's label with its badges beside it. */
	title: {
		display: "inline-flex",
		alignItems: "center",
		gap: "var(--semantic-dimension-space-gap-small)",
		maxInlineSize: "100%",
	},
	/** The lines under a row's label. */
	lines: {
		display: "flex",
		flexDirection: "column",
		gap: "var(--semantic-dimension-space-gap-xx-small)",
		overflowWrap: "anywhere",
	},
	/** Key names side by side, far enough apart to read as two. */
	names: {
		display: "flex",
		flexWrap: "wrap",
		columnGap: "var(--semantic-dimension-space-gap-medium)",
		font: "var(--semantic-typography-code-secondary)",
	},
	/** The providers to add, apart from the list above them. */
	add: { paddingBlockStart: "var(--semantic-dimension-space-padding-small)" },
	/** Badges side by side, on more lines when they don't fit. */
	wrap: {
		display: "flex",
		flexWrap: "wrap",
		alignItems: "center",
		gap: "var(--semantic-dimension-space-gap-small)",
	},
	/** A stack's resources, a little apart from its name and its outputs. */
	resources: { paddingBlock: "var(--semantic-dimension-space-padding-xx-small)" },
	/** A row's controls at its end. */
	end: { display: "inline-flex", alignItems: "center", gap: "var(--semantic-dimension-space-gap-small)" },
	/** A state's dot and word. */
	state: {
		display: "inline-flex",
		alignItems: "center",
		gap: "var(--semantic-dimension-space-gap-x-small)",
		whiteSpace: "nowrap",
	},
	dot: {
		flex: "none",
		inlineSize: "0.5em",
		blockSize: "0.5em",
		borderRadius: "var(--semantic-dimension-radius-full)",
	},
	/** A name as code reads it. */
	code: { font: "var(--semantic-typography-code-secondary)" },
	/** What a person may copy. */
	copyable: { userSelect: "text", WebkitUserSelect: "text" },
	missing: { color: "var(--semantic-color-text-warning)" },
	error: { color: "var(--semantic-color-text-negative)" },
	/** A run's log: its own scroll past a screenful. */
	log: { maxBlockSize: "24rem", overflow: "auto" },
} as const satisfies Record<string, CSSProperties>;

export function ConnectionSettings({ held, readOnly }: Props) {
	const { status, project, keys, serviceKeys, problem, stacks, runs } = held.data;
	const { t } = useMessages(messages);
	return (
		<Stack align="stretch" data-alchemy-status={status} gap="xxSmall">
			<RowNote>{t("intro")}</RowNote>
			{status === "unconnected" ? (
				<FirstSignIn held={held} readOnly={readOnly} />
			) : (
				<>
					<Connection held={held} project={project} readOnly={readOnly} status={status} />
					<ErrorLine text={status === "failed" ? t(reasonOf(problem)) : undefined} />
					<Providers held={held} names={keys} readOnly={readOnly} />
					<AppSecrets held={held} names={serviceKeys} readOnly={readOnly} />
					<Stacks held={held} readOnly={readOnly} stacks={stacks} />
					<Runs held={held} runs={runs} />
				</>
			)}
		</Stack>
	);
}

/** Before the first sign-in: what connecting opens up, and the form. */
function FirstSignIn({ held, readOnly }: Pick<Props, "held" | "readOnly">) {
	const { t } = useMessages(messages);
	const names = PROVIDERS.slice(0, NAMED_PROVIDERS).map((provider) => provider.name);
	return (
		<>
			<RowNote>{t("worksWith", names.join(", "))}</RowNote>
			<RowHeading>{t("signInTitle")}</RowHeading>
			<RowNote>{t("signInNote")}</RowNote>
			{readOnly || held.can.edit === undefined ? null : <SignIn held={held} project={DEFAULT_PROJECT} />}
		</>
	);
}

/** The connection's row, its sheet holding what can be done with it. */
function Connection({
	held,
	readOnly,
	project,
	status,
}: Pick<Props, "held" | "readOnly"> & { readonly project: string; readonly status: "connected" | "failed" }) {
	const { t } = useMessages(messages);
	const [open, setOpen] = useState(false);
	const editable = !readOnly && held.can.edit !== undefined;
	return (
		<>
			<RowList>
				<ValueRow
					data={{ "data-alchemy-connection": "" }}
					description={project}
					Icon={KeyIcon}
					label={t("infisical")}
					onChoose={editable ? () => setOpen(true) : undefined}
					value={<State tone={status === "connected" ? "positive" : "negative"}>{t(status)}</State>}
				/>
			</RowList>
			{open && editable ? (
				<RowSheet Icon={KeyIcon} line={t("connectionLine")} onClose={() => setOpen(false)} title={t("infisical")}>
					{({ close }) => <ConnectionActions close={close} held={held} project={project} />}
				</RowSheet>
			) : null}
		</>
	);
}

/** Checks the connection, or replaces its sign-in. */
function ConnectionActions({
	held,
	project,
	close,
}: Pick<Props, "held"> & { readonly project: string; readonly close: () => void }) {
	const { t } = useMessages(messages);
	const checking = useAction(held);
	const [replacing, setReplacing] = useState(false);
	const [works, setWorks] = useState<boolean | undefined>(undefined);
	const { problem } = held.data;
	const check = async () => {
		const edit = held.can.edit;
		if (edit === undefined) return;
		setWorks(undefined);
		const result = await checking.run((ctx) => edit.check({}, ctx));
		if (result.kind === "done") setWorks(result.value);
	};
	return (
		<>
			<RowList>
				<ActionRow
					data={{ "data-alchemy-check": "" }}
					disabled={checking.pending}
					Icon={RefreshIcon}
					label={t("check")}
					onChoose={() => void check()}
				/>
				<ActionRow
					data={{ "data-alchemy-replace": "" }}
					Icon={LogoutIcon}
					label={t(replacing ? "cancel" : "reconnect")}
					onChoose={() => setReplacing(!replacing)}
				/>
			</RowList>
			{replacing ? null : <RowNote>{t(works === true ? "checked" : "checkNote")}</RowNote>}
			<ErrorLine text={checking.error ?? (works === false ? t(reasonOf(problem)) : undefined)} />
			{replacing ? <SignIn held={held} onDone={close} project={project} /> : null}
		</>
	);
}

/** The sign-in: the project and the machine identity's client ID and secret. */
function SignIn({ held, project, onDone }: Pick<Props, "held"> & { project: string; onDone?: () => void }) {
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
		onDone?.();
	};
	return (
		<Form aria-label={t("connect")} onFormSubmit={() => void save()} style={styles.inset}>
			<Stack align="stretch" gap="medium">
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
				<Stack align="end">
					<Button data-alchemy-connect disabled={!ready} pending={action.pending} type="submit">
						{t("connect")}
					</Button>
				</Stack>
			</Stack>
		</Form>
	);
}

/** Which key sheet is open: a provider's, one key's by its name, or a new one's. */
type OpenSheet =
	| { readonly kind: "provider"; readonly provider: Provider }
	| { readonly kind: "key"; readonly name: string }
	| { readonly kind: "new" };

/** The keys at `/` in Infisical by the provider they are for, and every other provider a press away. */
function Providers({ held, names, readOnly }: Pick<Props, "held" | "readOnly"> & { names: readonly string[] }) {
	const { t } = useMessages(messages);
	const [sheet, setSheet] = useState<OpenSheet | undefined>(undefined);
	const edit = readOnly ? undefined : held.can.edit;
	const { saved, available, others } = sortKeys(names);
	const opens = (next: OpenSheet) => (edit === undefined ? undefined : () => setSheet(next));
	return (
		<section data-alchemy-providers="">
			<RowHeading>{t("providers")}</RowHeading>
			<RowNote>{t("providersNote")}</RowNote>
			{names.length === 0 ? <RowNote>{t("noProviders")}</RowNote> : null}
			{names.length === 0 ? null : (
				<RowList>
					{saved.map(({ provider, saved: own, missing }) => (
						<ValueRow
							data={{ "data-alchemy-provider": provider.id, "data-alchemy-missing": String(missing.length) }}
							description={
								<span style={styles.lines}>
									<KeyNames names={own} />
									{missing.length === 0 ? null : (
										<span style={styles.missing}>{t("missingKeys", missing.join(", "))}</span>
									)}
								</span>
							}
							key={provider.id}
							label={provider.name}
							onChoose={opens({ kind: "provider", provider })}
							value={
								<State tone={missing.length === 0 ? "positive" : "warning"}>
									{missing.length === 0 ? t("keysSaved", own.length) : t("keysMissing", missing.length)}
								</State>
							}
						/>
					))}
					{others.map((name) => (
						<ValueRow
							description={t("otherKey")}
							key={name}
							label={<KeyNames names={[name]} />}
							onChoose={opens({ kind: "key", name })}
							value={<State tone="positive">{t("keysSaved", 1)}</State>}
						/>
					))}
				</RowList>
			)}
			{edit === undefined ? null : (
				<>
					<div style={styles.add}>
						<RowNote>{t("addProvider")}</RowNote>
					</div>
					<div style={{ ...styles.inset, ...styles.wrap }}>
						{available.map((provider) => (
							<AddChip
								data-alchemy-add-provider={provider.id}
								key={provider.id}
								label={t("addProviderNamed", provider.name)}
								onClick={() => setSheet({ kind: "provider", provider })}
							>
								{provider.name}
							</AddChip>
						))}
						<AddChip data-alchemy-add-key="" onClick={() => setSheet({ kind: "new" })}>
							{t("addOtherKey")}
						</AddChip>
					</div>
				</>
			)}
			{sheet === undefined || edit === undefined ? null : (
				<RowSheet
					Icon={CloudIcon}
					line={t(sheet.kind === "new" ? "otherKeyLine" : "keyLine")}
					note={t("neverShown")}
					onClose={() => setSheet(undefined)}
					title={
						sheet.kind === "provider" ? sheet.provider.name : sheet.kind === "key" ? sheet.name : t("addOtherKey")
					}
				>
					{({ close }) => (
						<>
							{sheet.kind === "provider" && sheet.provider.external ? (
								<RowNote>{t("externalProvider", sheet.provider.name)}</RowNote>
							) : null}
							<KeyForm
								fields={
									sheet.kind === "provider"
										? fieldsOf(sheet.provider, names)
										: sheet.kind === "key"
											? [sheet.name]
											: undefined
								}
								held={held}
								hint={t("otherKeyHint")}
								hook={{ "data-alchemy-save-key": "" }}
								names={names}
								onDone={close}
								placeholder="PROVIDER_API_KEY"
								save={(name, value, ctx) => edit.setKey({ name, value }, ctx)}
							/>
						</>
					)}
				</RowSheet>
			)}
		</section>
	);
}

/** The app secrets' names at `/services` in Infisical, each opening its form, and a way to add one. */
function AppSecrets({ held, names, readOnly }: Pick<Props, "held" | "readOnly"> & { names: readonly string[] }) {
	const { t } = useMessages(messages);
	const [sheet, setSheet] = useState<Exclude<OpenSheet, { kind: "provider" }> | undefined>(undefined);
	const edit = readOnly ? undefined : held.can.edit;
	return (
		<section data-alchemy-app-secrets="">
			<RowHeading>{t("appSecrets")}</RowHeading>
			<RowNote>{t("appSecretsNote")}</RowNote>
			{names.length === 0 && edit === undefined ? <RowNote>{t("noAppSecrets")}</RowNote> : null}
			<RowList>
				{names.map((name) => (
					<ValueRow
						data={{ "data-alchemy-service-key": name }}
						key={name}
						label={<span style={styles.code}>{name}</span>}
						onChoose={edit === undefined ? undefined : () => setSheet({ kind: "key", name })}
					/>
				))}
				{edit === undefined ? null : (
					<ActionRow
						data={{ "data-alchemy-add-service-key": "" }}
						Icon={AddIcon}
						label={t("addAppSecret")}
						onChoose={() => setSheet({ kind: "new" })}
					/>
				)}
			</RowList>
			{sheet === undefined || edit === undefined ? null : (
				<RowSheet
					Icon={BoltIcon}
					line={t(sheet.kind === "new" ? "appSecretLine" : "appSecretPath")}
					note={t("neverShown")}
					onClose={() => setSheet(undefined)}
					title={sheet.kind === "key" ? sheet.name : t("addAppSecret")}
				>
					{({ close }) => (
						<KeyForm
							fields={sheet.kind === "key" ? [sheet.name] : undefined}
							held={held}
							hint={t("appSecretHint")}
							hook={{ "data-alchemy-save-service-key": "" }}
							names={names}
							onDone={close}
							placeholder="OPENAI_API_KEY"
							save={(name, value, ctx) => edit.setServiceKey({ name, value }, ctx)}
						/>
					)}
				</RowSheet>
			)}
		</section>
	);
}

/**
 * Saves keys: a field for each of `fields`, or a name and a value without them. Only filled fields are sent, one after
 * the other, and each value leaves the page as soon as the server has it, so a refusal keeps only what wasn't saved.
 */
function KeyForm({
	held,
	fields,
	names,
	save,
	onDone,
	hint,
	placeholder,
	hook,
}: Pick<Props, "held"> & {
	readonly fields: readonly string[] | undefined;
	/** The names saved already: their fields say so. */
	readonly names: readonly string[];
	readonly save: (name: string, value: string, ctx: Context) => Promise<unknown>;
	readonly onDone: () => void;
	readonly hint: string;
	readonly placeholder: string;
	/** The Save button's test hook. */
	readonly hook: Readonly<Record<`data-${string}`, string>>;
}) {
	const { t } = useMessages(messages);
	const action = useAction(held);
	const [name, setName] = useState("");
	const [values, setValues] = useState<Readonly<Record<string, string>>>({});
	const newName = name.trim().toUpperCase();
	const invalid = newName !== "" && !KEY_NAME.test(newName);
	// A new key's value is kept under "" until it is sent, as its name is still being typed.
	const filled = (fields ?? [""]).filter((field) => (values[field] ?? "").trim() !== "");
	const ready = filled.length > 0 && (fields !== undefined || (newName !== "" && !invalid));
	const setValue = (field: string, value: string) => setValues((now) => ({ ...now, [field]: value }));
	const submit = async () => {
		if (!ready || action.pending) return;
		const result = await action.run(async (ctx) => {
			for (const field of filled) {
				await save(field === "" ? newName : field, values[field] ?? "", ctx);
				// The server has it: the page drops it at once, so the secret never lingers in an input or the DOM.
				setValue(field, "");
			}
		});
		if (result.kind === "done") onDone();
	};
	return (
		<Form aria-label={t("save")} onFormSubmit={() => void submit()} style={styles.inset}>
			<Stack align="stretch" gap="medium">
				{fields === undefined ? (
					<>
						<TextField
							hint={invalid ? t("keyNameRule") : hint}
							label={t("keyName")}
							name="name"
							onChange={setName}
							placeholder={placeholder}
							value={name}
						/>
						<TextField
							label={t("keyValue")}
							name="value"
							onChange={(value) => setValue("", value)}
							secret
							value={values[""] ?? ""}
						/>
					</>
				) : (
					fields.map((field) => (
						<TextField
							key={field}
							label={<span style={styles.code}>{field}</span>}
							name={field}
							onChange={(value) => setValue(field, value)}
							placeholder={names.includes(field) ? t("savedPlaceholder") : undefined}
							secret={!isPlain(field)}
							value={values[field] ?? ""}
						/>
					))
				)}
				<ErrorLine text={action.error} />
				<Stack align="end">
					<Button {...hook} disabled={!ready} pending={action.pending} type="submit">
						{t("save")}
					</Button>
				</Stack>
			</Stack>
		</Form>
	);
}

/** Every deployed stack+stage with its public outputs and its protection mark. */
function Stacks({ held, readOnly, stacks }: Pick<Props, "held" | "readOnly"> & { stacks: readonly StackSummary[] }) {
	const { t } = useMessages(messages);
	return (
		<section data-alchemy-stacks="">
			<RowHeading>{t("stacks")}</RowHeading>
			<RowNote>{t(stacks.length === 0 ? "noStacks" : "stacksNote")}</RowNote>
			{stacks.length === 0 ? null : (
				<RowList>
					{stacks.map((stack) => (
						<StackRow held={held} key={`${stack.stack}:${stack.stage}`} readOnly={readOnly} stack={stack} />
					))}
				</RowList>
			)}
		</section>
	);
}

/** One deployed stack: what it made, what it publishes, where it lives, and a way to protect it. */
function StackRow({ held, readOnly, stack }: Pick<Props, "held" | "readOnly"> & { stack: StackSummary }) {
	const { t } = useMessages(messages);
	const protect = readOnly ? undefined : held.can.protect;
	const action = useAction(held);
	const at = `${stack.stack}:${stack.stage}`;
	const hidden = stack.resources.length - SHOWN_RESOURCES;
	return (
		<>
			<ValueRow
				control={
					protect === undefined ? undefined : (
						<Button
							data-alchemy-toggle-protect={at}
							hierarchy={stack.protected ? "tertiary" : "secondary"}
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
					)
				}
				data={{ "data-alchemy-protected": String(stack.protected), "data-alchemy-stack": at }}
				description={
					<span style={{ ...styles.lines, ...styles.copyable }}>
						{stack.resources.length === 0 ? null : (
							<span style={{ ...styles.wrap, ...styles.resources }}>
								{stack.resources.slice(0, SHOWN_RESOURCES).map((resource) => (
									<Badge key={resource.fqn} variant="outline">
										{`${resource.logicalId} · ${resource.resourceType}`}
									</Badge>
								))}
								{hidden > 0 ? <span>{t("moreResources", hidden)}</span> : null}
							</span>
						)}
						{outputsOf(stack.outputs).map(([name, value]) => (
							<span key={name}>
								{`${name}: `}
								<OutputValue value={value} />
							</span>
						))}
						<span>{`${stack.folder}/${stack.config}`}</span>
					</span>
				}
				label={
					<span style={styles.title}>
						{stack.stack}
						<Badge>{stack.stage}</Badge>
						{stack.protected ? <Badge semantic="warning">{t("protectedLabel")}</Badge> : null}
					</span>
				}
			/>
			{action.error === undefined ? null : (
				<li>
					<ErrorLine text={action.error} />
				</li>
			)}
		</>
	);
}

/** An output's value: a web address as a link, a masked secret as code, anything else as it is. */
function OutputValue({ value }: { readonly value: string }) {
	if (/^https?:\/\//.test(value))
		return (
			<Link href={value} rel="noreferrer" target="_blank" variant="inherit">
				{value}
			</Link>
		);
	return <span style={value === "<redacted>" ? styles.code : undefined}>{value}</span>;
}

/** The newest runs, the rest on request, each with its cleaned log behind a toggle. */
function Runs({ held, runs }: Pick<Props, "held"> & { runs: readonly RunSummary[] }) {
	const { t } = useMessages(messages);
	const [all, setAll] = useState(false);
	return (
		<section data-alchemy-runs="">
			<RowHeading>{t("runs")}</RowHeading>
			{runs.length === 0 ? (
				<RowNote>{t("noRuns")}</RowNote>
			) : (
				<RowList>
					{(all ? runs : runs.slice(0, SHOWN_RUNS)).map((run) => (
						<RunRow held={held} key={run.id} run={run} />
					))}
					{all || runs.length <= SHOWN_RUNS ? null : (
						<ActionRow
							data={{ "data-alchemy-all-runs": "" }}
							label={t("showAllRuns", runs.length)}
							onChoose={() => setAll(true)}
						/>
					)}
				</RowList>
			)}
		</section>
	);
}

/** How each run status reads: its dot's colour and its word. */
const RUN_STATUS = {
	running: { tone: "information", word: "running" },
	succeeded: { tone: "positive", word: "succeeded" },
	failed: { tone: "negative", word: "runFailed" },
} as const;

/** One run: what it ran, on what, who ran it and when, how it went, and its log once asked for. */
function RunRow({ held, run }: Pick<Props, "held"> & { run: RunSummary }) {
	const { t } = useMessages(messages);
	const read = held.can.read;
	const action = useAction(held);
	const [log, setLog] = useState<string | undefined>(undefined);
	const status = RUN_STATUS[run.status];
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
		<>
			<ValueRow
				control={
					<span style={styles.end}>
						<State tone={status.tone}>{t(status.word)}</State>
						{read === undefined ? null : (
							<Button
								aria-expanded={log !== undefined}
								data-alchemy-run-log-toggle={run.id}
								density="compact"
								hierarchy="tertiary"
								onClick={() => void toggle()}
								pending={action.pending}
							>
								{t(log === undefined ? "showLog" : "hideLog")}
							</Button>
						)}
					</span>
				}
				data={{ "data-alchemy-run": run.id, "data-alchemy-run-status": run.status }}
				description={
					<span style={styles.lines}>
						<span>{t("ranBy", run.who, run.startedAt)}</span>
						{run.summary === "" ? null : <span>{run.summary}</span>}
						{run.error === "" ? null : <span style={{ ...styles.error, ...styles.copyable }}>{run.error}</span>}
					</span>
				}
				label={
					<span style={styles.title}>
						{`${run.command} ${run.stack}`}
						<Badge>{run.stage}</Badge>
					</span>
				}
			/>
			{log === undefined && action.error === undefined ? null : (
				<li style={styles.inset}>
					<ErrorLine text={action.error} />
					{log === undefined ? null : (
						<CodeSnippet data-alchemy-run-log={run.id} style={styles.log}>
							{log === "" ? t("emptyLog") : log}
						</CodeSnippet>
					)}
				</li>
			)}
		</>
	);
}

/** How something stands: a coloured dot and its word. */
function State({
	tone,
	children,
}: {
	readonly tone: "positive" | "warning" | "negative" | "information";
	readonly children: string;
}) {
	return (
		<span style={styles.state}>
			<span aria-hidden="true" style={{ ...styles.dot, background: `var(--semantic-color-icon-${tone})` }} />
			{children}
		</span>
	);
}

/** A small badge: what something is called or marked as. */
function Badge({
	semantic = "neutral",
	variant = "soft",
	children,
}: {
	readonly semantic?: "neutral" | "warning";
	readonly variant?: "soft" | "outline";
	readonly children: string;
}) {
	return (
		<Chip.Root density="compact" semantic={semantic} variant={variant}>
			<Chip.Label>{children}</Chip.Label>
		</Chip.Root>
	);
}

/** A badge that adds what it names when pressed. */
function AddChip({
	label,
	onClick,
	children,
	...hook
}: {
	/** What the press does, where the name alone doesn't say it. */
	readonly label?: string;
	readonly onClick: () => void;
	readonly children: string;
} & { readonly [hook: `data-${string}`]: string }) {
	return (
		<Chip.Root render={<button aria-label={label} onClick={onClick} type="button" />} variant="outline" {...hook}>
			<Chip.Icon>
				<AddIcon />
			</Chip.Icon>
			<Chip.Label>{children}</Chip.Label>
		</Chip.Root>
	);
}

/** Master keys' names, as code. */
function KeyNames({ names }: { readonly names: readonly string[] }) {
	return (
		<span style={styles.names}>
			{names.map((name) => (
				<span data-alchemy-key={name} key={name}>
					{name}
				</span>
			))}
		</span>
	);
}

/** One labelled field; `secret` hides what is typed. */
function TextField(props: {
	readonly label: ReactNode;
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly name?: string;
	readonly hint?: string;
	readonly placeholder?: string;
	readonly secret?: boolean;
}) {
	return (
		<Field.Root>
			<Field.Label>{props.label}</Field.Label>
			<Input
				autoComplete="off"
				name={props.name}
				onValueChange={props.onChange}
				placeholder={props.placeholder}
				spellCheck={false}
				type={props.secret === true ? "password" : "text"}
				value={props.value}
			/>
			{props.hint === undefined ? null : <Field.Description>{props.hint}</Field.Description>}
		</Field.Root>
	);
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
