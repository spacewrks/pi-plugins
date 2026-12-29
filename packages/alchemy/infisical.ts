// The Infisical calls the plugin makes: sign in as a machine identity, find a project by its slug, read its secrets, and
// write one. An error never carries a response's body or a request's: either may hold a secret.

/** Infisical's US cloud, where accounts live unless they chose another region. */
const BASE = "https://us.infisical.com";

/** The one environment and folder the master keys are in. */
const WHERE = { environment: "prod", secretPath: "/" } as const;

const TIMEOUT_MS = 20_000;

/** A machine identity's Universal Auth sign-in. */
export type Identity = { readonly clientId: string; readonly clientSecret: string };

/** Why Infisical couldn't be used: the sign-in refused, no access to the project, or anything else. */
export type InfisicalReason = "badSignIn" | "noAccess" | "unreachable";

export class InfisicalError extends Error {
	readonly reason: InfisicalReason;

	constructor(reason: InfisicalReason, what: string) {
		super(`alchemy: ${what}`);
		this.reason = reason;
	}
}

/** A signed-in connection to one project. */
export type Project = {
	/** Every master key, by name. */
	read(): Promise<ReadonlyMap<string, string>>;
	/** Adds key `name`, or replaces its value. */
	write(name: string, value: string): Promise<void>;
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

	const read = async () => {
		const query = new URLSearchParams({ projectId: project, ...WHERE, viewSecretValue: "true" });
		const answer = await json(await call("GET", `/api/v4/secrets?${query}`, token), "reading secrets");
		const secrets = (answer as { secrets?: unknown }).secrets;
		if (!Array.isArray(secrets)) throw new InfisicalError("unreachable", "reading secrets answered no list");
		return new Map(secrets.map((secret) => [field(secret, "secretKey"), field(secret, "secretValue")] as const));
	};
	return {
		read,
		write: async (name, value) => {
			const method = (await read()).has(name) ? "PATCH" : "POST";
			const body = { projectId: project, ...WHERE, secretValue: value };
			await json(await call(method, `/api/v4/secrets/${encodeURIComponent(name)}`, token, body), "writing a secret");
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
