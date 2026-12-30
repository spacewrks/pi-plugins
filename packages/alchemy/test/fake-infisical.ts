// Infisical's answers for one project, in memory: its sign-in, master keys at `/` and service keys at `/services`,
// all a test's to change.
import assert from "node:assert/strict";

export class FakeInfisical {
	clientSecret = "the-client-secret";
	readonly keys = new Map<string, string>();
	readonly serviceKeys = new Map<string, string>();
	servicesFolderExists = false;

	/** Answers as Infisical does; a refused sign-in's body repeats the secret, which nobody may show. */
	readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = new URL(String(input));
		const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
		if (url.pathname === "/api/v1/auth/universal-auth/login")
			return body.clientSecret === this.clientSecret
				? Response.json({ accessToken: "token" })
				: Response.json({ message: `bad ${body.clientSecret}` }, { status: 401 });
		assert.equal(new Headers(init?.headers).get("authorization"), "Bearer token");
		if (url.pathname === "/api/v1/projects/slug/alchemy-master-keys") return Response.json({ id: "project" });
		if (url.pathname === "/api/v2/folders" && init?.method === "POST") {
			if (body.name === "services") this.servicesFolderExists = true;
			return Response.json({ folder: { id: "folder-services", name: body.name } });
		}
		if (url.pathname === "/api/v4/secrets") {
			const secretPath = url.searchParams.get("secretPath") ?? "/";
			if (secretPath === "/services") {
				if (!this.servicesFolderExists && this.serviceKeys.size === 0) {
					return Response.json({ message: "Folder not found" }, { status: 404 });
				}
				return Response.json({
					secrets: [...this.serviceKeys].map(([secretKey, secretValue]) => ({ secretKey, secretValue })),
				});
			}
			return Response.json({
				secrets: [...this.keys].map(([secretKey, secretValue]) => ({ secretKey, secretValue })),
			});
		}
		const name = url.pathname.split("/").at(-1)!;
		const secretPath = body.secretPath ?? "/";
		const target = secretPath === "/services" ? this.serviceKeys : this.keys;
		assert.equal(init?.method, target.has(name) ? "PATCH" : "POST");
		target.set(name, body.secretValue);
		return Response.json({});
	};
}
