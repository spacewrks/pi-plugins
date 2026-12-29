// Infisical's answers for one project, in memory: its sign-in and its keys, both a test's to change.
import assert from "node:assert/strict";

export class FakeInfisical {
	clientSecret = "the-client-secret";
	readonly keys = new Map<string, string>();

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
		if (url.pathname === "/api/v4/secrets")
			return Response.json({
				secrets: [...this.keys].map(([secretKey, secretValue]) => ({ secretKey, secretValue })),
			});
		const name = url.pathname.split("/").at(-1)!;
		assert.equal(init?.method, this.keys.has(name) ? "PATCH" : "POST");
		this.keys.set(name, body.secretValue);
		return Response.json({});
	};
}
