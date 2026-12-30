// The Infisical calls the plugin makes: sign in as a machine identity, find a project by its slug, read and write
// master keys at `/` and app service keys at `/services`. An error never carries a response's body or a request's:
// either may hold a secret.

/** Infisical's US cloud, where accounts live unless they chose another region. */
const BASE = "https://us.infisical.com";

/** The environment keys live in. */
const ENVIRONMENT = "prod";

/** Master keys live at `/`; app service keys live at `/services`. */
export const MASTER_PATH = "/";
export const SERVICES_PATH = "/services";

/** The folder under `/` that holds app service keys. */
const SERVICES_FOLDER = "services";

const TIMEOUT_MS = 20_000;

/** A machine identity's Universal Auth sign-in. */
export type Identity = { readonly clientId: string; readonly clientSecret: string };

/** Why Infisical couldn't be used: the sign-in refused, no access to the project, or anything else. */
export type InfisicalReason = "badSignIn" | "noAccess" | "unreachable";

/**
 * Why Infisical could not be used. Its message names a call and a status and nothing else: a response body may repeat a
 * secret, and so may a request's (the sign-in's carries the client secret), so neither is ever put in an error.
 */
export class InfisicalError extends Error {
	readonly reason: InfisicalReason;

	constructor(reason: InfisicalReason, what: string) {
		super(`alchemy: ${what}`);
		this.reason = reason;
	}
}

/** A signed-in connection to one project. */
export type Project = {
	/** Fresh access token from this sign-in, for the runner's `INFISICAL_TOKEN` env var (never stored or shown). */
	readonly accessToken: string;
	/** Every master key at `/`, by name. */
	read(): Promise<ReadonlyMap<string, string>>;
	/** Adds master key `name` at `/`, or replaces its value. */
	write(name: string, value: string): Promise<void>;
	/** Every app service key at `/services`, by name; empty when the folder does not exist yet. */
	readServices(): Promise<ReadonlyMap<string, string>>;
	/** Adds app service key `name` at `/services`, creating the folder if needed, or replaces its value. */
	writeService(name: string, value: string): Promise<void>;
};

/** Signs in as `identity` and finds project `slug`. */
export async function openProject(identity: Identity, slug: string, fetcher: typeof fetch = fetch): Promise<Project> {
	const call = async (method: string, path: string, token?: string, body?: unknown) => {
		try {
			return await fetcher(`${BASE}${path}`, {
				method,
				headers: {
					...(body === undefined ? {} : { "content-type": "application/json" }),
					...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
				},
				...(body === undefined ? {} : { body: JSON.stringify(body) }),
				signal: AbortSignal.timeout(TIMEOUT_MS),
			});
		} catch {
			throw new InfisicalError("unreachable", `${method} to Infisical failed`);
		}
	};

	const login = await call("POST", "/api/v1/auth/universal-auth/login", undefined, identity);
	if (login.status >= 400 && login.status < 500 && login.status !== 429)
		throw new InfisicalError("badSignIn", `sign-in answered ${login.status}`);
	const token = field(await json(login, "sign-in"), "accessToken");

	const found = await call("GET", `/api/v1/projects/slug/${encodeURIComponent(slug)}`, token);
	const project = field(await json(found, "project lookup"), "id");

	const readAt = async (secretPath: string, missingIsEmpty: boolean): Promise<ReadonlyMap<string, string>> => {
		const query = new URLSearchParams({
			projectId: project,
			environment: ENVIRONMENT,
			secretPath,
			viewSecretValue: "true",
		});
		const response = await call("GET", `/api/v4/secrets?${query}`, token);
		if (missingIsEmpty && response.status === 404) return new Map();
		const answer = await json(response, "reading secrets");
		const secrets = (answer as { secrets?: unknown }).secrets;
		if (!Array.isArray(secrets)) throw new InfisicalError("unreachable", "reading secrets answered no list");
		return new Map(secrets.map((secret) => [field(secret, "secretKey"), field(secret, "secretValue")] as const));
	};

	/** Whether this project's `/services` folder is known to exist, so a second write does not make it again. */
	let servicesFolderReady = false;

	const ensureServicesFolder = async () => {
		if (servicesFolderReady) return;
		const response = await call("POST", "/api/v2/folders", token, {
			projectId: project,
			environment: ENVIRONMENT,
			name: SERVICES_FOLDER,
			path: MASTER_PATH,
		});
		// 200/201 created it; 400/409 say it is already there.
		if (!response.ok && response.status !== 400 && response.status !== 409) {
			await json(response, "creating the /services folder");
		}
		servicesFolderReady = true;
	};

	const writeAt = async (secretPath: string, name: string, value: string, missingIsEmpty: boolean) => {
		const existing = await readAt(secretPath, missingIsEmpty);
		const method = existing.has(name) ? "PATCH" : "POST";
		const body = { projectId: project, environment: ENVIRONMENT, secretPath, secretValue: value };
		await json(await call(method, `/api/v4/secrets/${encodeURIComponent(name)}`, token, body), "writing a secret");
	};

	return {
		accessToken: token,
		read: () => readAt(MASTER_PATH, false),
		write: (name, value) => writeAt(MASTER_PATH, name, value, false),
		readServices: () => readAt(SERVICES_PATH, true),
		writeService: async (name, value) => {
			// The folder first (a write into a missing folder is refused), then the secret: posted when new, patched when
			// it is there.
			await ensureServicesFolder();
			await writeAt(SERVICES_PATH, name, value, true);
		},
	};
}

/** `response`'s JSON; a refusal as an `InfisicalError` naming `what` and the status alone. */
async function json(response: Response, what: string): Promise<unknown> {
	if (!response.ok) {
		const refused = response.status === 401 || response.status === 403 || response.status === 404;
		throw new InfisicalError(refused ? "noAccess" : "unreachable", `${what} answered ${response.status}`);
	}
	try {
		return await response.json();
	} catch {
		throw new InfisicalError("unreachable", `${what} answered no JSON`);
	}
}

/** The text `value` has as `key`. */
function field(value: unknown, key: string): string {
	const text = typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
	if (typeof text !== "string") throw new InfisicalError("unreachable", `an answer had no ${key}`);
	return text;
}
