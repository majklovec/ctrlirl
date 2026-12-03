/*
 * OAuth sign-in (server/core/auth/oauth): the state store, the four
 * providers (authorize URLs, code exchange against a mocked fetch, profile
 * parsing, the Apple client-secret JWT) and the end-to-end callback flow
 * through createAuth (JIT provisioning, account linking by email, state
 * single-use). No real provider is contacted.
 */
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	mock,
	test,
} from "bun:test";
import {
	createHash,
	verify as cryptoVerify,
	generateKeyPairSync,
	type KeyObject,
	sign,
} from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAuth } from "../server/core/auth/auth";
import {
	buildAppleClientSecret,
	decodeUnsecuredJwtPayload,
	pkceChallenge,
	verifyIdToken,
} from "../server/core/auth/oauth/base";
import { AppleProvider } from "../server/core/auth/oauth/providers/apple";
import { GoogleProvider } from "../server/core/auth/oauth/providers/google";
import { KickProvider } from "../server/core/auth/oauth/providers/kick";
import { TwitchProvider } from "../server/core/auth/oauth/providers/twitch";
import { OAuthStateStore } from "../server/core/auth/oauth/state_store";
import { SESSION_COOKIE } from "../shared/auth";

const BASE_URL = "http://127.0.0.1:19999";
const stateStore = new OAuthStateStore();
const pending = stateStore.start("google");

/* ---- state store ------------------------------------------------------ */

describe("OAuthStateStore", () => {
	test("start + take consume the entry exactly once", () => {
		const entry = stateStore.start("twitch");
		expect(entry.state).toHaveLength(43); // 32 bytes base64url
		expect(entry.codeVerifier).toBeTruthy();
		const first = stateStore.take(entry.state, "twitch");
		expect(first?.state).toBe(entry.state);
		expect(stateStore.take(entry.state, "twitch")).toBeNull();
	});

	test("a state bound to another provider is rejected", () => {
		const entry = stateStore.start("kick");
		expect(stateStore.take(entry.state, "google")).toBeNull();
	});

	test("an expired state is rejected", () => {
		const entry = stateStore.start("google");
		const realNow = Date.now;
		try {
			Date.now = () => realNow() + 11 * 60 * 1000;
			expect(stateStore.take(entry.state, "google")).toBeNull();
		} finally {
			Date.now = realNow;
		}
	});

	test("unknown / missing state is rejected", () => {
		expect(stateStore.take("nope", "google")).toBeNull();
		expect(stateStore.take(null, "google")).toBeNull();
	});
});

/* ---- shared helpers --------------------------------------------------- */

describe("pkceChallenge", () => {
	test("is the base64url S256 of the verifier", () => {
		const v = "a-test-verifier";
		const expected = createHash("sha256")
			.update(v)
			.digest("base64")
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/, "");
		expect(pkceChallenge(v)).toBe(expected);
	});
});

/* ---- providers --------------------------------------------------------- */

describe("providers: authorize URLs", () => {
	const p = stateStore.start("google");

	test("google: full parameter set with PKCE", () => {
		const url = new GoogleProvider("cid", "secret", BASE_URL).buildAuthorizeUrl(
			p,
		);
		expect(url).not.toBeNull();
		const u = new URL(url!);
		expect(u.origin + u.pathname).toBe(
			"https://accounts.google.com/o/oauth2/v2/auth",
		);
		expect(u.searchParams.get("client_id")).toBe("cid");
		expect(u.searchParams.get("redirect_uri")).toBe(
			`${BASE_URL}/auth/google/callback`,
		);
		expect(u.searchParams.get("response_type")).toBe("code");
		expect(u.searchParams.get("scope")).toBe("openid email profile");
		expect(u.searchParams.get("state")).toBe(p.state);
		expect(u.searchParams.get("code_challenge")).toBe(
			pkceChallenge(p.codeVerifier),
		);
		expect(u.searchParams.get("code_challenge_method")).toBe("S256");
	});

	test("kick: PKCE mandatory, openid scope (the access token carries the profile)", () => {
		const url = new KickProvider("cid", "secret", BASE_URL).buildAuthorizeUrl(
			p,
		);
		const u = new URL(url!);
		expect(u.origin).toBe("https://id.kick.com");
		expect(u.searchParams.get("scope")).toBe("openid profile email");
		expect(u.searchParams.get("code_challenge_method")).toBe("S256");
		expect(u.searchParams.get("state")).toBe(p.state);
	});

	test("twitch: no PKCE, email scope", () => {
		const url = new TwitchProvider("cid", "secret", BASE_URL).buildAuthorizeUrl(
			p,
		);
		const u = new URL(url!);
		expect(u.origin).toBe("https://id.twitch.tv");
		expect(u.searchParams.get("scope")).toBe("user:read:email");
		expect(u.searchParams.get("code_challenge")).toBeNull();
		expect(u.searchParams.get("state")).toBe(p.state);
	});

	test("apple: form_post + nonce (a key is required to enable it)", () => {
		const dir = mkdtempSync(join(tmpdir(), "oauth-apple-test-"));
		writeFileSync(join(dir, "test.p8"), "not-a-real-key");
		const provider = new AppleProvider({
			clientId: "com.test.app",
			teamId: "TEAM1",
			keyId: "KEY1",
			privateKeyPath: join(dir, "test.p8"),
			baseUrl: BASE_URL,
		});
		rmSync(dir, { recursive: true, force: true });
		const url = provider.buildAuthorizeUrl(p);
		const u = new URL(url!);
		expect(u.origin).toBe("https://appleid.apple.com");
		expect(u.searchParams.get("response_mode")).toBe("form_post");
		expect(u.searchParams.get("scope")).toBe("name email");
		expect(u.searchParams.get("nonce")).toBe(p.nonce);
		expect(u.searchParams.get("code_challenge")).toBe(
			pkceChallenge(p.codeVerifier),
		);
	});

	test("an unconfigured provider is disabled and returns no URL", () => {
		expect(new GoogleProvider("", "", BASE_URL).enabled).toBe(false);
		expect(
			new GoogleProvider("", "", BASE_URL).buildAuthorizeUrl(p),
		).toBeNull();
		expect(
			new AppleProvider({
				clientId: "",
				teamId: "",
				keyId: "",
				privateKeyPath: "",
				baseUrl: BASE_URL,
			}).enabled,
		).toBe(false);
	});
});

/* ---- providers: code exchange (mocked fetch) --------------------------- */

function mockFetch(handler: (url: string, init?: RequestInit) => Response) {
	const original = globalThis.fetch;
	globalThis.fetch = mock(async (input, init) =>
		handler(input as string, init),
	) as unknown as typeof fetch;
	return () => {
		globalThis.fetch = original;
	};
}

describe("providers: code exchange", () => {
	let restoreFetch: () => void;
	afterEach(() => restoreFetch?.());

	test("google: token endpoint body + userinfo profile parsing", async () => {
		const calls: { url: string; body?: string }[] = [];
		restoreFetch = mockFetch((url, init) => {
			calls.push({ url, body: init?.body?.toString() });
			if (url.startsWith("https://oauth2.googleapis.com/token"))
				return Response.json({
					access_token: "ga",
					id_token: "it",
					token_type: "Bearer",
				});
			if (url.startsWith("https://openidconnect.googleapis.com/v1/userinfo"))
				return Response.json({
					sub: "g-123",
					email: "guser@example.com",
					name: "G User",
					picture: "https://example.com/p.png",
				});
			throw new Error(`unexpected fetch: ${url}`);
		});

		const profile = await new GoogleProvider(
			"cid",
			"secret",
			BASE_URL,
		).exchangeCode(pending, "the-code");
		expect(profile).toEqual({
			subject: "g-123",
			email: "guser@example.com",
			displayName: "G User",
			avatarUrl: "https://example.com/p.png",
			raw: expect.objectContaining({ sub: "g-123" }),
		});

		const tokenCall = calls.find((c) => c.url.includes("/token"));
		expect(tokenCall?.body).toContain("grant_type=authorization_code");
		expect(tokenCall?.body).toContain("code=the-code");
		expect(tokenCall?.body).toContain("code_verifier");
		expect(tokenCall?.body).toContain("client_id=cid");
		expect(tokenCall?.body).toContain("client_secret=secret");
		expect(tokenCall?.body).toContain(
			`redirect_uri=${encodeURIComponent(BASE_URL)}`,
		);
	});

	test("kick: profile parsed from the JWT access token claims", async () => {
		restoreFetch = mockFetch((url, init) => {
			if (url.startsWith("https://id.kick.com/oauth/token")) {
				const body = new URLSearchParams(init?.body?.toString());
				expect(body.get("grant_type")).toBe("authorization_code");
				expect(body.get("code_verifier")).toBe(pending.codeVerifier);
				const claims = {
					sub: "kick-42",
					email: "kuser@example.com",
					given_name: "Kick",
					family_name: "User",
					nickname: "kuser",
					picture: "https://example.com/k.png",
				};
				const jwt = [
					Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
					Buffer.from(JSON.stringify(claims)).toString("base64url"),
					"x",
				].join(".");
				return Response.json({ access_token: jwt, token_type: "bearer" });
			}
			throw new Error(`unexpected fetch: ${url}`);
		});

		const profile = await new KickProvider(
			"cid",
			"secret",
			BASE_URL,
		).exchangeCode(pending, "the-code");
		expect(profile.subject).toBe("kick-42");
		expect(profile.email).toBe("kuser@example.com");
		expect(profile.displayName).toBe("Kick User");
	});

	test("twitch: two-step exchange, Client-Id header on the user lookup", async () => {
		// An object property instead of a bare `let` so flow analysis keeps
		// the declared type across the mock closure.
		const helix = { headers: null as Headers | null };
		restoreFetch = mockFetch((url, init) => {
			if (url.startsWith("https://id.twitch.tv/oauth2/token"))
				return Response.json({
					access_token: "ta",
					token_type: "bearer",
					scope: "user:read:email",
				});
			if (url.startsWith("https://api.twitch.tv/helix/users")) {
				helix.headers =
					init?.headers != null
						? new Headers(init.headers as Record<string, string>)
						: null;
				return Response.json({
					data: [
						{
							id: "tw-9",
							login: "twlogin",
							display_name: "TW User",
							profile_image_url: "https://example.com/t.png",
							email: "tuser@example.com",
						},
					],
				});
			}
			throw new Error(`unexpected fetch: ${url}`);
		});

		const profile = await new TwitchProvider(
			"cid",
			"secret",
			BASE_URL,
		).exchangeCode(pending, "the-code");
		expect(profile.subject).toBe("tw-9");
		expect(profile.email).toBe("tuser@example.com");
		expect(helix.headers?.get("client-id")).toBe("cid");
		expect(helix.headers?.get("authorization")).toBe("Bearer ta");
	});

	test("a refused exchange throws (the callback redirects to the login page)", async () => {
		restoreFetch = mockFetch((url) => {
			if (url.startsWith("https://id.kick.com/oauth/token"))
				return Response.json({ error: "invalid_grant" }, { status: 400 });
			throw new Error(`unexpected fetch: ${url}`);
		});
		await expect(
			new KickProvider("cid", "secret", BASE_URL).exchangeCode(pending, "bad"),
		).rejects.toThrow();
	});
});

/* ---- Apple client secret + ID token ------------------------------------ */

const appleKeys = generateKeyPairSync("rsa", {
	modulusLength: 2048,
	keyEncoding: "pkcs8",
});

describe("apple: client secret JWT", () => {
	test("is a well-formed RS256 JWT with the required claims", () => {
		const secret = buildAppleClientSecret({
			provider: "apple",
			clientId: "com.test.app",
			clientSecret: "",
			redirectUri: "",
			teamId: "TEAM1",
			keyId: "KEY1",
			privateKey: appleKeys.privateKey.export({
				type: "pkcs8",
				format: "pem",
			}) as string,
		});
		const [h, payload, sig] = secret.split(".");
		expect(JSON.parse(Buffer.from(h, "base64url").toString())).toEqual({
			alg: "RS256",
			typ: "JWT",
		});
		const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
		expect(claims.iss).toBe("TEAM1");
		expect(claims.sub).toBe("com.test.app");
		expect(claims.aud).toBe("https://appleid.apple.com");
		expect(claims.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
		expect(
			verifyRS256(
				`${h}.${payload}`,
				appleKeys.publicKey,
				Buffer.from(sig, "base64url"),
			),
		).toBe(true);
	});

	function verifyRS256(
		input: string,
		publicKey: KeyObject,
		signature: Buffer,
	): boolean {
		// RSASSA-PKCS1-v1_5 (the default for "sha256"): dsaEncoding is
		// irrelevant, so a plain PEM key works with the standard overload.
		const pem = publicKey.export({ type: "spki", format: "pem" });
		return cryptoVerify("sha256", input, pem, signature);
	}
});

describe("apple: ID token verification against a JWKS", () => {
	function forgeIdToken(kid: string, claims: Record<string, unknown>): string {
		const header = Buffer.from(
			JSON.stringify({ alg: "RS256", typ: "JWT", kid }),
		).toString("base64url");
		const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
		const sig = cryptoSign(`${header}.${payload}`);
		return `${header}.${payload}.${sig}`;
	}
	function cryptoSign(input: string): string {
		return sign("sha256", Buffer.from(input), {
			key: appleKeys.privateKey,
			dsaEncoding: "ieee-p1363",
		}).toString("base64url");
	}

	test("accepts a token signed by the JWKS key", async () => {
		const jwk = appleKeys.publicKey.export({ format: "jwk" }) as Record<
			string,
			unknown
		>;
		restoreFetchForJwks = mockFetch((url) => {
			if (url.startsWith("https://appleid.apple.com/auth/keys"))
				return Response.json({ keys: [{ ...jwk, kid: "k1" }] });
			throw new Error(`unexpected fetch: ${url}`);
		});
		const claims = {
			iss: "https://appleid.apple.com",
			aud: "com.test.app",
			sub: "ap-1",
			email: "apuser@example.com",
			name: "Ap User",
			exp: Math.floor(Date.now() / 1000) + 300,
		};
		const verified = await verifyIdToken(
			forgeIdToken("k1", claims),
			"https://appleid.apple.com/auth/keys",
			"https://appleid.apple.com",
			"com.test.app",
		);
		expect(verified["sub"]).toBe("ap-1");
	});

	test("rejects a token with the wrong audience", async () => {
		restoreFetchForJwks = mockFetch(() =>
			Response.json({
				keys: [
					{
						...(appleKeys.publicKey.export({ format: "jwk" }) as object),
						kid: "k1",
					},
				],
			}),
		);
		const token = forgeIdToken("k1", {
			iss: "https://appleid.apple.com",
			aud: "some.other.app",
			sub: "ap-1",
			exp: Math.floor(Date.now() / 1000) + 300,
		});
		await expect(
			verifyIdToken(
				token,
				"https://appleid.apple.com/auth/keys",
				"https://appleid.apple.com",
				"com.test.app",
			),
		).rejects.toThrow("audience");
	});
});
let restoreFetchForJwks: (() => void) | undefined;
afterEach(() => restoreFetchForJwks?.());

/* ---- decodeUnsecuredJwtPayload ---------------------------------------- */

describe("decodeUnsecuredJwtPayload", () => {
	test("parses the payload of a three-segment token", () => {
		const token = [
			Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url"),
			Buffer.from(JSON.stringify({ sub: "x", email: "y" })).toString(
				"base64url",
			),
			"z",
		].join(".");
		expect(decodeUnsecuredJwtPayload(token)).toEqual({ sub: "x", email: "y" });
	});
	test("returns null for non-JWTs", () => {
		expect(decodeUnsecuredJwtPayload("not-a-jwt")).toBeNull();
		expect(decodeUnsecuredJwtPayload("a.?.c")).toBeNull();
	});
});

/* ---- end-to-end through createAuth ------------------------------------- */

describe("callback flow (JIT provisioning)", () => {
	const envBackup: Record<string, string | undefined> = {};
	let dir: string;
	let restoreFetch: (() => void) | undefined;

	beforeAll(() => {
		dir = mkdtempSync(join(tmpdir(), "oauth-flow-test-"));
	});
	afterAll(() => {
		rmSync(dir, { recursive: true, force: true });
	});
	beforeEach(() => {
		for (const key of [
			"AUTH_BASE_URL",
			"AUTH_GOOGLE_CLIENT_ID",
			"AUTH_GOOGLE_CLIENT_SECRET",
			"AUTH_APPLE_CLIENT_ID",
			"AUTH_APPLE_TEAM_ID",
			"AUTH_APPLE_KEY_ID",
			"AUTH_APPLE_PRIVATE_KEY_PATH",
		])
			envBackup[key] = process.env[key];
		process.env["AUTH_BASE_URL"] = BASE_URL;
		process.env["AUTH_GOOGLE_CLIENT_ID"] = "test-google-id";
		process.env["AUTH_GOOGLE_CLIENT_SECRET"] = "test-google-secret";
	});
	afterEach(() => {
		restoreFetch?.();
		restoreFetch = undefined;
		for (const [key, value] of Object.entries(envBackup))
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
	});

	function googleFetchMock(profile: Record<string, unknown> = {}) {
		restoreFetch = mockFetch((url) => {
			if (url.startsWith("https://oauth2.googleapis.com/token"))
				return Response.json({ access_token: "ga" });
			if (url.startsWith("https://openidconnect.googleapis.com/v1/userinfo"))
				return Response.json({
					sub: "g-jit",
					email: "jit-user@example.com",
					name: "JIT User",
					...profile,
				});
			throw new Error(`unexpected fetch: ${url}`);
		});
	}

	async function startGoogle(auth: Awaited<ReturnType<typeof createAuth>>) {
		const res = auth.oauthStartResponse("google");
		expect(res.status).toBe(302);
		const location = res.headers.get("location");
		expect(location).toBeTruthy();
		return new URL(location!).searchParams.get("state") ?? "";
	}

	test("a new identity is JIT-provisioned and gets a session cookie", async () => {
		const auth = await createAuth({
			noAuth: false,
			databaseFile: join(dir, "jit.sqlite"),
		});
		expect((await auth.listOAuthProvidersResponse().json()).providers).toEqual([
			"google",
		]);
		const state = await startGoogle(auth);

		googleFetchMock();
		const res = await auth.oauthCallbackResponse(
			"google",
			new Request(`${BASE_URL}/auth/google/callback?code=c1&state=${state}`),
		);
		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toBe("/");
		const cookie = res.headers.get("set-cookie") ?? "";
		expect(cookie).toContain(`${SESSION_COOKIE}=`);
		expect(cookie).toContain("HttpOnly");

		const sessionUser = (() => {
			const id = cookie.split(";")[0].slice(SESSION_COOKIE.length + 1);
			return auth.userFromRequest(
				new Request("http://x/", {
					headers: { cookie: `${SESSION_COOKIE}=${id}` },
				}),
			);
		})();
		expect(sessionUser).toBe("jit-user"); // login derived from the email
	});

	test("the state is single-use: a replayed callback is rejected", async () => {
		const auth = await createAuth({
			noAuth: false,
			databaseFile: join(dir, "state.sqlite"),
		});
		const state = await startGoogle(auth);
		googleFetchMock();
		const url = `${BASE_URL}/auth/google/callback?code=c1&state=${state}`;
		expect(
			(await auth.oauthCallbackResponse("google", new Request(url))).status,
		).toBe(302);
		const replay = await auth.oauthCallbackResponse("google", new Request(url));
		expect(replay.headers.get("location")).toBe("/login?oauth_error=1");
	});

	test("an identity with an existing account's email links to it", async () => {
		const auth = await createAuth({
			noAuth: false,
			databaseFile: join(dir, "link.sqlite"),
		});
		// Bootstrap the first (admin) account with the matching email.
		const reg = await auth.registerResponse(
			new Request("http://x/api/register", {
				method: "POST",
				body: JSON.stringify({
					username: "existing-user",
					password: "password-1234",
				}),
				headers: { "content-type": "application/json" },
			}),
		);
		expect(reg.status).toBe(201);

		const state = await startGoogle(auth);
		googleFetchMock({ sub: "g-link", email: "existing-user@example.com" });
		const res = await auth.oauthCallbackResponse(
			"google",
			new Request(`${BASE_URL}/auth/google/callback?code=c1&state=${state}`),
		);
		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toBe("/");
		const cookie = res.headers.get("set-cookie") ?? "";
		const id = cookie.split(";")[0].slice(SESSION_COOKIE.length + 1);
		expect(
			auth.userFromRequest(
				new Request("http://x/", {
					headers: { cookie: `${SESSION_COOKIE}=${id}` },
				}),
			),
		).toBe("existing-user");
	});

	test("a provider that is not configured 404s", async () => {
		const auth = await createAuth({
			noAuth: false,
			databaseFile: join(dir, "none.sqlite"),
		});
		expect(auth.oauthStartResponse("twitch").status).toBe(404);
		expect(
			(
				await auth.oauthCallbackResponse(
					"twitch",
					new Request(`${BASE_URL}/auth/twitch/callback?code=c&state=s`),
				)
			).status,
		).toBe(404);
	});

	test("--no-auth exposes no providers", async () => {
		const auth = await createAuth({
			noAuth: true,
			databaseFile: join(dir, "na.sqlite"),
		});
		expect((await auth.listOAuthProvidersResponse().json()).providers).toEqual(
			[],
		);
		expect(auth.oauthStartResponse("google").status).toBe(404);
	});

	test("apple: form_post callback through the full flow", async () => {
		// A key + env enable the apple provider.
		const p8 = appleKeys.privateKey.export({
			type: "pkcs8",
			format: "pem",
		}) as string;
		const keyPath = join(dir, "test.p8");
		writeFileSync(keyPath, p8);
		process.env["AUTH_APPLE_CLIENT_ID"] = "com.test.app";
		process.env["AUTH_APPLE_TEAM_ID"] = "TEAM1";
		process.env["AUTH_APPLE_KEY_ID"] = "KEY1";
		process.env["AUTH_APPLE_PRIVATE_KEY_PATH"] = keyPath;

		const auth = await createAuth({
			noAuth: false,
			databaseFile: join(dir, "apple.sqlite"),
		});
		expect(
			(await auth.listOAuthProvidersResponse().json()).providers,
		).toContain("apple");
		const res = auth.oauthStartResponse("apple");
		const state = new URL(res.headers.get("location")!).searchParams.get(
			"state",
		)!;

		// Forge an ID token signed by our test key; the JWKS fetch is mocked.
		const jwk = appleKeys.publicKey.export({ format: "jwk" }) as Record<
			string,
			unknown
		>;
		const idToken = (() => {
			const header = Buffer.from(
				JSON.stringify({ alg: "RS256", typ: "JWT", kid: "k1" }),
			).toString("base64url");
			const payload = Buffer.from(
				JSON.stringify({
					iss: "https://appleid.apple.com",
					aud: "com.test.app",
					sub: "ap-jit",
					email: "apjit@example.com",
					name: "Ap JIT",
					exp: Math.floor(Date.now() / 1000) + 300,
				}),
			).toString("base64url");
			const sig = sign("sha256", Buffer.from(`${header}.${payload}`), {
				key: appleKeys.privateKey,
				dsaEncoding: "ieee-p1363",
			}).toString("base64url");
			return `${header}.${payload}.${sig}`;
		})();
		restoreFetch = mockFetch((url) => {
			if (url.startsWith("https://appleid.apple.com/auth/token"))
				return Response.json({ id_token: idToken, access_token: "at" });
			if (url.startsWith("https://appleid.apple.com/auth/keys"))
				return Response.json({
					keys: [{ ...jwk, kid: "k1" } as Record<string, unknown>],
				});
			throw new Error(`unexpected fetch: ${url}`);
		});

		const callback = await auth.oauthCallbackResponse(
			"apple",
			new Request(`${BASE_URL}/auth/apple/callback`, {
				method: "POST",
				headers: { "content-type": "application/x-www-form-urlencoded" },
				body: `code=apcode&state=${state}`,
			}),
		);
		expect(callback.status).toBe(302);
		expect(callback.headers.get("location")).toBe("/");
		const cookie = callback.headers.get("set-cookie") ?? "";
		const id = cookie.split(";")[0].slice(SESSION_COOKIE.length + 1);
		expect(
			auth.userFromRequest(
				new Request("http://x/", {
					headers: { cookie: `${SESSION_COOKIE}=${id}` },
				}),
			),
		).toBe("apjit");
	});
});
