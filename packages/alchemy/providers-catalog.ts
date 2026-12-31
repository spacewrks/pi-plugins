// The Alchemy providers the Settings part offers by name, with the variables each one's package reads, taken from its
// `AuthProvider`. A list of shortcuts, never a limit: every key saved reaches every run, so a provider missing here works
// with its key saved under its own name.

/** One key a provider needs: the variables it accepts for it, the one offered first. */
export type NeededKey = readonly [offered: string, ...alternatives: string[]];

/** One provider offered by name. */
export type Provider = {
	readonly id: string;
	readonly name: string;
	/** What it can't work without. */
	readonly needs: readonly NeededKey[];
	/** What it also reads, listed under it when saved. */
	readonly reads?: readonly string[];
	/** Not one of Alchemy's own packages (`@alchemy.run/*`): a project brings a community one or its own. */
	readonly external?: true;
};

/** The providers, the most used first: the order they are offered and listed in. */
export const PROVIDERS: readonly Provider[] = [
	{
		id: "cloudflare",
		name: "Cloudflare",
		needs: [["CLOUDFLARE_API_TOKEN"], ["CLOUDFLARE_ACCOUNT_ID"]],
		reads: ["CLOUDFLARE_API_KEY", "CLOUDFLARE_EMAIL"],
	},
	{
		id: "aws",
		name: "AWS",
		needs: [["AWS_ACCESS_KEY_ID"], ["AWS_SECRET_ACCESS_KEY"], ["AWS_REGION", "AWS_DEFAULT_REGION"]],
		reads: ["AWS_ACCOUNT_ID", "AWS_SESSION_TOKEN"],
	},
	{ id: "boat", name: "Boat", needs: [["BOAT_API_KEY"]], reads: ["BOAT_ORG", "BOAT_API_BASE_URL"] },
	{ id: "github", name: "GitHub", needs: [["GITHUB_TOKEN", "GITHUB_ACCESS_TOKEN"]], reads: ["GITHUB_BASE_URL"] },
	{ id: "neon", name: "Neon", needs: [["NEON_API_KEY"]] },
	{
		id: "planetscale",
		name: "PlanetScale",
		needs: [["PLANETSCALE_API_TOKEN_ID"], ["PLANETSCALE_API_TOKEN"], ["PLANETSCALE_ORGANIZATION"]],
	},
	{ id: "stripe", name: "Stripe", needs: [["STRIPE_API_KEY"]] },
	{ id: "workos", name: "WorkOS", needs: [["WORKOS_API_KEY"]], external: true },
	{ id: "telnyx", name: "Telnyx", needs: [["TELNYX_API_KEY"]], external: true },
	{ id: "fly", name: "Fly.io", needs: [["FLY_API_TOKEN"]], reads: ["SPRITES_TOKEN"] },
	{ id: "railway", name: "Railway", needs: [["RAILWAY_API_TOKEN"]] },
	{ id: "hetzner", name: "Hetzner", needs: [["HCLOUD_TOKEN"]] },
	{
		id: "digitalocean",
		name: "DigitalOcean",
		needs: [["DIGITALOCEAN_TOKEN", "DIGITALOCEAN_ACCESS_TOKEN", "DIGITALOCEAN_API_KEY"]],
		reads: ["SPACES_ACCESS_KEY_ID", "SPACES_SECRET_ACCESS_KEY"],
	},
	{
		id: "turso",
		name: "Turso",
		needs: [["TURSO_API_TOKEN", "TURSO_API_KEY"]],
		reads: ["TURSO_ORGANIZATION"],
	},
	{ id: "prisma", name: "Prisma", needs: [["PRISMA_SERVICE_TOKEN", "PRISMA_API_TOKEN"]] },
	{ id: "convex", name: "Convex", needs: [["CONVEX_ACCESS_TOKEN"]], reads: ["CONVEX_TEAM_ID"] },
	{ id: "modal", name: "Modal", needs: [["MODAL_TOKEN_ID"], ["MODAL_TOKEN_SECRET"]] },
	{ id: "daytona", name: "Daytona", needs: [["DAYTONA_API_KEY"]], reads: ["DAYTONA_ORGANIZATION_ID"] },
	{ id: "e2b", name: "E2B", needs: [["E2B_API_KEY", "E2B_ACCESS_TOKEN"]], reads: ["E2B_TEAM_ID"] },
	{ id: "axiom", name: "Axiom", needs: [["AXIOM_TOKEN", "AXIOM_API_KEY"]], reads: ["AXIOM_ORG_ID"] },
];

/** The values that are no secret and are easier typed in sight; every other field hides what is typed. */
const PLAIN: ReadonlySet<string> = new Set(["AWS_REGION", "AWS_DEFAULT_REGION", "PLANETSCALE_ORGANIZATION"]);

/** Whether `name`'s value may show while it is typed. */
export function isPlain(name: string): boolean {
	return PLAIN.has(name);
}

/** A provider with a key saved: which of its keys are, and which it still needs (by the name offered). */
export type SavedProvider = {
	readonly provider: Provider;
	readonly saved: readonly string[];
	readonly missing: readonly string[];
};

/** The saved keys' names by what they are for: providers with a key, providers without one, and keys of no provider here. */
export function sortKeys(names: readonly string[]): {
	readonly saved: readonly SavedProvider[];
	readonly available: readonly Provider[];
	readonly others: readonly string[];
} {
	const left = new Set(names);
	const saved: SavedProvider[] = [];
	const available: Provider[] = [];
	for (const provider of PROVIDERS) {
		const own = [...provider.needs.flat(), ...(provider.reads ?? [])].filter((name) => left.delete(name));
		if (own.length === 0) {
			available.push(provider);
			continue;
		}
		const missing = provider.needs
			.filter((key) => !key.some((name) => own.includes(name)))
			.map(([offered]) => offered);
		saved.push({ provider, saved: own, missing });
	}
	return { saved, available, others: [...left] };
}

/** The fields a provider's form shows: each key it needs, under the name it is saved as already, else the offered one. */
export function fieldsOf(provider: Provider, names: readonly string[]): readonly string[] {
	return provider.needs.map((key) => key.find((name) => names.includes(name)) ?? key[0]);
}
