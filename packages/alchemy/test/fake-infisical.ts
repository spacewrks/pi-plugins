// Infisical's answers for one project, in memory: its sign-in, master keys at `/` and service keys at `/services`, the
// calls it received, and knobs a test turns to make it refuse. A refusal's body repeats the very secrets the plugin
// must never show (the client secret, the access token, every key value), so a test that passes proves no body reached
// a person: an error carries a status and nothing else.
import assert from "node:assert/strict";

/** The project a sign-in finds by its slug. */
export const FAKE_PROJECT = "alchemy-master-keys";

/** One call the fake answered: what the plugin asked for, never what it answered. */
export type RecordedCall = {
	readonly method: string;
	readonly path: string;
	/** The `secretPath` the call named (a read's query, a write's body); `""` when it names none. */
	readonly secretPath: string;
	/** The secret's name for a write (`/api/v4/secrets/<name>`), else `""`. */
	readonly name: string;
	/** The JSON body the plugin sent (it holds key values: a test compares its fields, never the whole). */
	readonly body: Record<string, unknown>;
};

/** What every refusal's body opens with: a test looks for it to prove no body reached a person. */
export const REFUSAL_BODY = "the answer repeats what nobody may show";

export class FakeInfisical {
	/** The access token a good sign-in answers (never a real one; a test looks for it everywhere). */
	readonly accessToken = "the-access-token";
	/** The only client secret that signs in. */
	clientSecret = "the-client-secret";
	readonly projectId = "the-project-id";
	/** Master keys at `/`, by name. */
	readonly keys = new Map<string, string>();
	/** Service keys at `/services`, by name. */
	readonly serviceKeys = new Map<string, string>();
	/** Whether `/services` exists; `writeService`'s folder call turns it on. */
	servicesFolderExists = false;
	/** Every call it answered, in order. */
	readonly calls: RecordedCall[] = [];

	/** Answer every sign-in `status` (a body echoing the client secret). */
	signInStatus: number | undefined;
	/** What `GET /api/v1/projects/slug/...` answers; 200 finds the project. */
	projectStatus = 200;
	/** What reading `/` answers; 200 says the secrets. */
	readStatus = 200;
	/** What reading `/services` answers; 200 says the secrets (404 first: the folder does not exist yet). */
	servicesReadStatus = 200;
	/** What `POST /api/v2/folders` answers: 200 / 201 created, 400 / 409 already there. */
	folderStatus = 200;
	/** What writing a secret answers; 200 takes it. */
	writeStatus = 200;

	/** Answers as Infisical does; a refusal's body repeats the secret, which nobody may show. */
	readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = new URL(String(input));
		const method = (init?.method ?? "GET").toUpperCase();
		const body: Record<string, unknown> =
			init?.body === undefined ? {} : (JSON.parse(String(init.body)) as Record<string, unknown>);
		const queryPath = url.searchParams.get("secretPath") ?? "";
		const secretPath = queryPath !== "" ? queryPath : typeof body.secretPath === "string" ? body.secretPath : "";
		const name = url.pathname.startsWith("/api/v4/secrets/")
			? decodeURIComponent(url.pathname.slice("/api/v4/secrets/".length))
			: "";
		this.calls.push({ method, path: url.pathname, secretPath, name, body });

		if (url.pathname === "/api/v1/auth/universal-auth/login") {
			if (this.signInStatus !== undefined) return this.refusal(this.signInStatus);
			return body.clientSecret === this.clientSecret
				? Response.json({ accessToken: this.accessToken })
				: this.refusal(401);
		}
		assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${this.accessToken}`);
		if (url.pathname === `/api/v1/projects/slug/${FAKE_PROJECT}`) {
			return this.projectStatus === 200 ? Response.json({ id: this.projectId }) : this.refusal(this.projectStatus);
		}
		if (url.pathname === "/api/v2/folders") {
			// 200/201: made it now; 409 and 400: it is already there.
			if (this.folderStatus === 200 || this.folderStatus === 201 || this.folderStatus === 409) {
				this.servicesFolderExists = true;
			}
			return this.folderStatus < 400
				? Response.json({ folder: { id: "the-services-folder", name: "services" } }, { status: this.folderStatus })
				: this.refusal(this.folderStatus);
		}
		if (url.pathname === "/api/v4/secrets") {
			if (secretPath === "/services") {
				if (this.servicesReadStatus !== 200) return this.refusal(this.servicesReadStatus);
				if (!this.servicesFolderExists && this.serviceKeys.size === 0) return this.missingFolder();
				return Response.json({ secrets: [...this.serviceKeys].map(shown) });
			}
			if (this.readStatus !== 200) return this.refusal(this.readStatus);
			return Response.json({ secrets: [...this.keys].map(shown) });
		}
		if (name !== "") {
			const target = secretPath === "/services" ? this.serviceKeys : this.keys;
			// A secret that exists is patched; a new one is posted. Anything else is the plugin's mistake.
			assert.equal(method, target.has(name) ? "PATCH" : "POST", `${method} for ${name}`);
			assert.ok(secretPath === "/" || secretPath === "/services", `a write names a folder, not '${secretPath}'`);
			if (this.writeStatus !== 200) return this.refusal(this.writeStatus);
			target.set(name, String(body.secretValue));
			return Response.json({ secret: { secretKey: name } });
		}
		return Response.json({ message: "no such route" }, { status: 404 });
	};

	/** A refusal whose body repeats every secret the plugin knows, as a chatty server's might. */
	private refusal(status: number): Response {
		const values = [this.clientSecret, this.accessToken, ...this.keys.values(), ...this.serviceKeys.values()];
		return Response.json({ message: `${REFUSAL_BODY}: ${values.join(" ")}`, received: values }, { status });
	}

	/** `/services` before anyone made it. */
	private missingFolder(): Response {
		return Response.json({ message: "Folder not found" }, { status: 404 });
	}
}

function shown([secretKey, secretValue]: [string, string]): { secretKey: string; secretValue: string } {
	return { secretKey, secretValue };
}
