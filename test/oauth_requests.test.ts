/*
 * Exact outbound requests and failure messages of the OAuth providers
 * (server/core/auth/oauth/providers): the token request's method, headers
 * and parameter order, and the error each failed step throws.
 * test/oauth.test.ts covers the authorize URLs and the profile parsing.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppleProvider } from "../server/core/auth/oauth/providers/apple";
import { GoogleProvider } from "../server/core/auth/oauth/providers/google";
import { KickProvider } from "../server/core/auth/oauth/providers/kick";
import { TwitchProvider } from "../server/core/auth/oauth/providers/twitch";
import type {
	OAuthPending,
	OAuthProvider,
} from "../server/core/auth/oauth/types";

const BASE_URL = "http://127.0.0.1:19999";
const pending = (provider: string): OAuthPending => ({
	state: "the-state",
	provider,
	nonce: "the-nonce",
	codeVerifier: "the-verifier",
	expiresAt: Date.now() + 60_000,
});

interface Call {
	url: string;
	method: string;
	headers: Record<string, string>;
	params: [string, string][];
}

const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
});

/** Record every outbound call and answer it with `respond(url)`. */
function recordFetch(respond: (url: string) => Response): Call[] {
	const calls: Call[] = [];
	globalThis.fetch = mock(async (input: unknown, init?: RequestInit) => {
		const url = String(input);
		calls.push({
			url,
			method: init?.method ?? "GET",
			headers: Object.fromEntries(
				new Headers(init?.headers as HeadersInit | undefined),
			),
			params: init?.body ? [...new URLSearchParams(init.body.toString())] : [],
		});
		return respond(url);
	}) as unknown as typeof fetch;
	return calls;
}

/** The first failure a provider reports for the given responses. */
async function failure(
	provider: OAuthProvider,
	respond: (url: string) => Response,
): Promise<string> {
	recordFetch(respond);
	try {
		await provider.exchangeCode(pending(provider.id), "the-code");
	} catch (err) {
		return err instanceof Error ? err.message : String(err);
	}
	return "(no error)";
}

const FORM = { "content-type": "application/x-www-form-urlencoded" };
const jwt = (claims: Record<string, unknown>): string =>
	`${Buffer.from("{}").toString("base64url")}.${Buffer.from(
		JSON.stringify(claims),
	).toString("base64url")}.sig`;

describe("google", () => {
	const provider = new GoogleProvider("cid", "secret", BASE_URL);

	test("the token and userinfo requests", async () => {
		const calls = recordFetch((url) =>
			url.includes("/token")
				? Response.json({ access_token: "ga" })
				: Response.json({ sub: "g-1" }),
		);
		await provider.exchangeCode(pending("google"), "the-code");
		expect(calls).toEqual([
			{
				url: "https://oauth2.googleapis.com/token",
				method: "POST",
				headers: FORM,
				params: [
					["client_id", "cid"],
					["client_secret", "secret"],
					["code", "the-code"],
					["grant_type", "authorization_code"],
					["redirect_uri", `${BASE_URL}/auth/google/callback`],
					["code_verifier", "the-verifier"],
				],
			},
			{
				url: "https://openidconnect.googleapis.com/v1/userinfo",
				method: "GET",
				headers: { authorization: "Bearer ga" },
				params: [],
			},
		]);
	});

	test("each failed step names itself", async () => {
		expect(
			await failure(provider, () => Response.json({}, { status: 400 })),
		).toBe("google token exchange failed: HTTP 400");
		expect(await failure(provider, () => new Response("not json"))).toBe(
			"google token exchange failed: HTTP 200",
		);
		expect(await failure(provider, () => Response.json({}))).toBe(
			"google token response has no access token",
		);
		expect(
			await failure(provider, (url) =>
				url.includes("/token")
					? Response.json({ access_token: "ga" })
					: Response.json({}, { status: 401 }),
			),
		).toBe("google userinfo failed: HTTP 401");
		expect(
			await failure(provider, (url) =>
				url.includes("/token")
					? Response.json({ access_token: "ga" })
					: Response.json({ email: "x@example.com" }),
			),
		).toBe("google profile has no subject");
		expect(
			await failure(new GoogleProvider("", "", BASE_URL), () =>
				Response.json({}),
			),
		).toBe("google provider not configured");
	});
});

describe("twitch", () => {
	const provider = new TwitchProvider("cid", "secret", BASE_URL);

	test("the token request", async () => {
		const calls = recordFetch((url) =>
			url.includes("/oauth2/token")
				? Response.json({ access_token: "ta" })
				: Response.json({ data: [{ id: "t-1" }] }),
		);
		const profile = await provider.exchangeCode(pending("twitch"), "the-code");
		expect(calls[0]).toEqual({
			url: "https://id.twitch.tv/oauth2/token",
			method: "POST",
			headers: FORM,
			params: [
				["client_id", "cid"],
				["client_secret", "secret"],
				["code", "the-code"],
				["redirect_uri", `${BASE_URL}/auth/twitch/callback`],
				["grant_type", "authorization_code"],
			],
		});
		expect(calls[1].url).toBe("https://api.twitch.tv/helix/users");
		expect(profile).toEqual({
			subject: "t-1",
			email: null,
			displayName: null,
			avatarUrl: null,
			raw: { id: "t-1" },
		});
	});

	test("each failed step names itself", async () => {
		const withToken =
			(users: Response) =>
			(url: string): Response =>
				url.includes("/oauth2/token")
					? Response.json({ access_token: "ta" })
					: users;
		expect(
			await failure(provider, () => Response.json({}, { status: 403 })),
		).toBe("twitch token exchange failed: HTTP 403");
		expect(await failure(provider, () => Response.json({}))).toBe(
			"twitch token response has no access token",
		);
		expect(
			await failure(provider, withToken(Response.json({ data: [] }))),
		).toBe("twitch user lookup failed: HTTP 200");
		expect(
			await failure(provider, withToken(Response.json({}, { status: 500 }))),
		).toBe("twitch user lookup failed: HTTP 500");
		expect(
			await failure(provider, withToken(Response.json({ data: [{}] }))),
		).toBe("twitch user object has no id");
		expect(
			await failure(new TwitchProvider("", "", BASE_URL), () =>
				Response.json({}),
			),
		).toBe("twitch provider not configured");
	});
});

describe("kick", () => {
	const provider = new KickProvider("cid", "secret", BASE_URL);

	test("the token request and the name fallbacks", async () => {
		const calls = recordFetch(() =>
			Response.json({
				access_token: jwt({ sub: "k-1", nickname: "nick", picture: 7 }),
			}),
		);
		const profile = await provider.exchangeCode(pending("kick"), "the-code");
		expect(calls).toEqual([
			{
				url: "https://id.kick.com/oauth/token",
				method: "POST",
				headers: FORM,
				params: [
					["grant_type", "authorization_code"],
					["client_id", "cid"],
					["client_secret", "secret"],
					["redirect_uri", `${BASE_URL}/auth/kick/callback`],
					["code", "the-code"],
					["code_verifier", "the-verifier"],
				],
			},
		]);
		expect(profile).toEqual({
			subject: "k-1",
			email: null,
			displayName: "nick",
			avatarUrl: null,
			raw: { sub: "k-1", nickname: "nick", picture: 7 },
		});

		recordFetch(() =>
			Response.json({
				access_token: jwt({ sub: "k-2", given_name: "A", family_name: "B" }),
			}),
		);
		const named = await provider.exchangeCode(pending("kick"), "the-code");
		expect(named.displayName).toBe("A B");

		recordFetch(() => Response.json({ access_token: jwt({ sub: "k-3" }) }));
		const anonymous = await provider.exchangeCode(pending("kick"), "the-code");
		expect(anonymous.displayName).toBeNull();
	});

	test("each failed step names itself", async () => {
		expect(
			await failure(provider, () => Response.json({}, { status: 400 })),
		).toBe("kick token exchange failed: HTTP 400");
		expect(
			await failure(provider, () => Response.json({ access_token: "opaque" })),
		).toBe("kick token response has no JWT access token");
		expect(await failure(provider, () => Response.json({}))).toBe(
			"kick token response has no JWT access token",
		);
		expect(
			await failure(provider, () => Response.json({ access_token: jwt({}) })),
		).toBe("kick token has no subject");
		expect(
			await failure(new KickProvider("", "", BASE_URL), () =>
				Response.json({}),
			),
		).toBe("kick provider not configured");
	});
});

describe("apple", () => {
	const dir = mkdtempSync(join(tmpdir(), "oauth-apple-test-"));
	const keyPath = join(dir, "key.p8");
	writeFileSync(
		keyPath,
		generateKeyPairSync("rsa", { modulusLength: 2048 })
			.privateKey.export({ type: "pkcs8", format: "pem" })
			.toString(),
	);
	const provider = new AppleProvider({
		clientId: "com.test.app",
		teamId: "TEAM1",
		keyId: "KEY1",
		privateKeyPath: keyPath,
		baseUrl: BASE_URL,
	});
	rmSync(dir, { recursive: true, force: true });

	test("the token request", async () => {
		const calls = recordFetch(() => Response.json({}));
		await provider.exchangeCode(pending("apple"), "the-code").catch(() => {});
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe("https://appleid.apple.com/auth/token");
		expect(calls[0].method).toBe("POST");
		expect(calls[0].headers).toEqual(FORM);
		const secret = calls[0].params.find(([key]) => key === "client_secret");
		expect(secret?.[1].split(".")).toHaveLength(3);
		// The client secret is a freshly signed JWT; every other value is fixed.
		expect(
			calls[0].params.map(([key, value]) =>
				key === "client_secret" ? [key, ""] : [key, value],
			),
		).toEqual([
			["client_id", "com.test.app"],
			["client_secret", ""],
			["code", "the-code"],
			["grant_type", "authorization_code"],
			["redirect_uri", `${BASE_URL}/auth/apple/callback`],
			["code_verifier", "the-verifier"],
		]);
	});

	test("each failed step names itself", async () => {
		expect(
			await failure(provider, () => Response.json({}, { status: 400 })),
		).toBe("apple token exchange failed: HTTP 400");
		expect(await failure(provider, () => Response.json({}))).toBe(
			"apple token response has no id_token",
		);
		expect(await failure(new AppleProvider(), () => Response.json({}))).toBe(
			"apple provider not configured",
		);
	});
});
