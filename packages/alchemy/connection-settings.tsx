// The connection's Settings part: where it stands, the sign-in form, the master keys by name and a form to save one. A
// secret typed here is sent once and dropped from the page when the server took it.
import { Button, Field, Form, Input, Stack, Text } from "@earendil-works/elanor-react";
import { ErrorLine, type ThingSettingsProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { useState } from "react";
import { type ConnectionKind, DEFAULT_PROJECT } from "./contract.ts";
import { messages } from "./messages.ts";

/** What the part reads: its registration's `read` (`web.tsx`). */
export const SETTINGS_READ = ["status", "project", "keys", "problem"] as const;

type Props = ThingSettingsProps<typeof ConnectionKind, typeof SETTINGS_READ>;

export function ConnectionSettings({ held, readOnly }: Props) {
	const { status, project, keys, problem } = held.data;
	const edit = readOnly ? undefined : held.can.edit;
	const { t } = useMessages(messages);
	const checking = useAction(held);
	const [replacing, setReplacing] = useState(false);
	const signIn = edit !== undefined && (status === "unconnected" || replacing);
	return (
		<Stack align="stretch" gap="medium">
			<Text data-alchemy-status={status}>
				{status === "unconnected" ? t("unconnected") : `${t(status)}: ${project}`}
			</Text>
			<ErrorLine text={status === "failed" ? t(reasonOf(problem)) : undefined} />
			{signIn ? (
				<SignIn held={held} onDone={() => setReplacing(false)} project={project || DEFAULT_PROJECT} />
			) : null}
			{edit !== undefined && status !== "unconnected" ? (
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
			{status === "unconnected" ? null : (
				<Stack align="stretch" gap="small">
					<Text>{t("keys")}</Text>
					{keys.length === 0 ? <Text>{t("noKeys")}</Text> : null}
					{keys.map((name) => (
						<Text data-alchemy-key={name} key={name}>
							{name}
						</Text>
					))}
					{edit === undefined ? null : <SaveKey held={held} />}
				</Stack>
			)}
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
				autoComplete={props.secret === true ? "new-password" : "off"}
				onValueChange={props.onChange}
				placeholder={props.placeholder}
				type={props.secret === true ? "password" : "text"}
				value={props.value}
			/>
			{props.hint === undefined ? null : <Field.Description>{props.hint}</Field.Description>}
		</Field.Root>
	);
}

/** The message of a kept problem; one a newer version wrote reads as `unreachable`. */
function reasonOf(problem: string): "badSignIn" | "noAccess" | "unreachable" {
	return problem === "badSignIn" || problem === "noAccess" ? problem : "unreachable";
}
