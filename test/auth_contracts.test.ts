/*
 * Response contracts of the control server's auth object (server/core/auth):
 * the status, body and cookie of every account, invitation, token and OAuth
 * callback path that test/control_server_domains.test.ts and
 * test/oauth.test.ts do not already assert.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { createAuth } from "../server/core/auth/auth";
import { invitations } from "../server/core/schema";
import { createProjects } from "../server/pages/projects/backend/registry";
import { SESSION_COOKIE } from "../shared/auth";

type Auth = Awaited<ReturnType<typeof createAuth>>;

const ORIGIN = "http://localhost";
const PASSWORD = "password-1234";

const newAuth = (): Promise<Auth> =>
	createAuth({ noAuth: false, databaseFile: ":memory:" });

const post = (
	path: string,
	body: unknown,
	headers: Record<string, string> = {},
): Request =>
	new Request(`${ORIGIN}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json", ...headers },
		body: JSON.stringify(body),
	});

/** A POST whose body is the given raw text (unparsable by default). */
const malformed = (path: string, text = "{"): Request =>
	new Request(`${ORIGIN}${path}`, { method: "POST", body: text });

const get = (path: string, cookie?: string): Request =>
	new Request(`${ORIGIN}${path}`, cookie ? { headers: { cookie } } : undefined);

const register = (
	auth: Auth,
	username: string,
	invite?: string,
): Promise<Response> =>
	auth.registerResponse(
		post("/api/register", { username, password: PASSWORD, invite }),
	);

/** Log in and return the `name=value` session cookie pair. */
async function session(auth: Auth, username: string): Promise<string> {
	const login = await auth.loginResponse(
		post("/api/login", { username, password: PASSWORD }),
	);
	expect(login.status).toBe(200);
	return (login.headers.get("set-cookie") ?? "").split(";")[0];
}

/** Mint an invitation as `adminCookie`'s user and return its code. */
async function invite(auth: Auth, adminCookie: string): Promise<string> {
	const created = auth.createInvitationResponse(
		new Request(`${ORIGIN}/api/invitations`, {
			method: "POST",
			headers: { cookie: adminCookie },
		}),
	);
	expect(created.status).toBe(201);
	return ((await created.json()) as { code: string }).code;
}

describe("login", () => {
	test("malformed JSON and a JSON null are a 400", async () => {
		const auth = await newAuth();
		for (const text of ["{", "null"]) {
			const res = await auth.loginResponse(malformed("/api/login", text));
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ ok: false, error: "Invalid JSON" });
		}
	});

	test("a JSON body that is not an object carries no credentials", async () => {
		const auth = await newAuth();
		for (const text of ["42", '"alice"', "[]", "true"]) {
			const res = await auth.loginResponse(malformed("/api/login", text));
			expect(res.status).toBe(401);
		}
	});

	test("unknown users, wrong passwords and non-string fields share one 401", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		for (const body of [
			{ username: "nobody", password: PASSWORD },
			{ username: "alice", password: "wrong-password" },
			{ username: "Alice", password: PASSWORD },
			{ username: "alice" },
			{ username: 1, password: 2 },
			{},
		]) {
			const res = await auth.loginResponse(post("/api/login", body));
			expect(res.status).toBe(401);
			expect(await res.json()).toEqual({
				ok: false,
				error: "Invalid username or password",
			});
			expect(res.headers.get("set-cookie")).toBeNull();
		}
	});

	test("success sets the same cookie attributes behind HTTP and HTTPS", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		const headerSets: Record<string, string>[] = [
			{},
			{ "x-forwarded-proto": "https" },
		];
		for (const headers of headerSets) {
			const res = await auth.loginResponse(
				post("/api/login", { username: "alice", password: PASSWORD }, headers),
			);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ ok: true, user: "alice" });
			expect(res.headers.get("set-cookie")).toMatch(
				new RegExp(
					`^${SESSION_COOKIE}=[0-9a-f-]{36}; Path=/; HttpOnly; SameSite=Lax$`,
				),
			);
		}
	});

	test("--no-auth has no accounts to log into", async () => {
		const auth = await createAuth({ noAuth: true, databaseFile: ":memory:" });
		const res = await auth.loginResponse(
			post("/api/login", { username: "local", password: PASSWORD }),
		);
		expect(res.status).toBe(401);
	});
});

describe("registration", () => {
	test("malformed JSON and a JSON null are a 400", async () => {
		const auth = await newAuth();
		for (const text of ["{", "null"]) {
			const res = await auth.registerResponse(malformed("/api/register", text));
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ ok: false, error: "Invalid JSON" });
		}
	});

	test("a JSON body that is not an object fails field validation", async () => {
		const auth = await newAuth();
		for (const text of ["42", '"alice"', "[]", "true"]) {
			const res = await auth.registerResponse(malformed("/api/register", text));
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				ok: false,
				error: "Username and an 8+ character password are required",
			});
		}
	});

	test("a blank username, a short password and non-strings are a 400", async () => {
		const auth = await newAuth();
		for (const body of [
			{ username: "   ", password: PASSWORD },
			{ username: "alice", password: "short" },
			{ username: 1, password: PASSWORD },
			{ username: "alice" },
		]) {
			const res = await auth.registerResponse(post("/api/register", body));
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				ok: false,
				error: "Username and an 8+ character password are required",
			});
		}
		expect(auth.hasUsers()).toBe(false);
	});

	test("the username is trimmed", async () => {
		const auth = await newAuth();
		const res = await register(auth, "  alice  ");
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({ ok: true, user: "alice", admin: true });
		await session(auth, "alice");
	});

	test("the status endpoint reports whether an invite is needed", async () => {
		const auth = await newAuth();
		expect(auth.hasUsers()).toBe(false);
		expect(await auth.registerStatusResponse().json()).toEqual({
			ok: true,
			needsInvite: false,
		});
		await register(auth, "alice");
		expect(auth.hasUsers()).toBe(true);
		expect(await auth.registerStatusResponse().json()).toEqual({
			ok: true,
			needsInvite: true,
		});
	});

	test("unknown and expired invitation codes are a 403", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		const unknown = await register(auth, "bob", "no-such-code");
		expect(unknown.status).toBe(403);
		expect(await unknown.json()).toEqual({
			ok: false,
			error: "Invalid invitation code",
		});

		auth.db
			?.insert(invitations)
			.values({ code: "expired", expiresAt: "2000-01-01T00:00:00.000Z" })
			.run();
		const expired = await register(auth, "bob", "expired");
		expect(expired.status).toBe(403);
		expect(await expired.json()).toEqual({
			ok: false,
			error: "Invitation expired",
		});
	});

	test("a taken username is a 409 and leaves the invitation usable", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		const code = await invite(auth, await session(auth, "alice"));

		const taken = await register(auth, "alice", code);
		expect(taken.status).toBe(409);
		expect(await taken.json()).toEqual({
			ok: false,
			error: "That username is already taken",
		});

		const retry = await register(auth, "bob", ` ${code} `);
		expect(retry.status).toBe(201);
		expect(await retry.json()).toEqual({ ok: true, user: "bob", admin: false });
	});
});

describe("sessions", () => {
	test("a missing or unknown session cookie is anonymous", async () => {
		const auth = await newAuth();
		expect(auth.userFromRequest(get("/"))).toBeNull();
		expect(
			auth.userFromRequest(get("/", `${SESSION_COOKIE}=not-a-session`)),
		).toBeNull();
	});

	test("unauthorized() is a plain-text 401", async () => {
		const auth = await newAuth();
		const res = auth.unauthorized();
		expect(res.status).toBe(401);
		expect(await res.text()).toBe("Authentication required\n");
	});

	test("logout without a session still clears the cookie", async () => {
		const auth = await newAuth();
		const res = auth.logoutResponse(get("/api/logout"));
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
		expect(res.headers.get("set-cookie")).toBe(
			`${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
		);
	});
});

describe("profile and password", () => {
	test("whoami and profile report the session user", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		await register(
			auth,
			"bob",
			await invite(auth, await session(auth, "alice")),
		);

		expect(await auth.whoamiResponse("alice").json()).toEqual({
			ok: true,
			user: "alice",
		});
		expect(await auth.profileResponse("alice").json()).toEqual({
			ok: true,
			username: "alice",
			admin: true,
		});
		expect(await auth.profileResponse("bob").json()).toEqual({
			ok: true,
			username: "bob",
			admin: false,
		});
	});

	test("--no-auth has no profile", async () => {
		const auth = await createAuth({ noAuth: true, databaseFile: ":memory:" });
		const res = auth.profileResponse("local");
		expect(res.status).toBe(503);
		expect(await res.json()).toEqual({
			ok: false,
			error: "Authentication unavailable",
		});
	});

	test("a password change validates its input and the current password", async () => {
		const auth = await newAuth();
		await register(auth, "alice");

		for (const text of ["{", "null"]) {
			const bad = await auth.changePasswordResponse(
				malformed("/api/profile/password", text),
				"alice",
			);
			expect(bad.status).toBe(400);
			expect(await bad.json()).toEqual({ ok: false, error: "Invalid JSON" });
		}
		const primitive = await auth.changePasswordResponse(
			malformed("/api/profile/password", "42"),
			"alice",
		);
		expect(primitive.status).toBe(400);
		expect(await primitive.json()).toEqual({
			ok: false,
			error: "A current password and a non-empty new password are required",
		});

		for (const body of [
			{ current: PASSWORD },
			{ current: PASSWORD, new: "" },
			{ current: 1, new: "next-password" },
		]) {
			const res = await auth.changePasswordResponse(
				post("/api/profile/password", body),
				"alice",
			);
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({
				ok: false,
				error: "A current password and a non-empty new password are required",
			});
		}

		const wrong = await auth.changePasswordResponse(
			post("/api/profile/password", { current: "nope", new: "next-password" }),
			"alice",
		);
		expect(wrong.status).toBe(401);
		expect(await wrong.json()).toEqual({
			ok: false,
			error: "Invalid username or password",
		});
	});

	test("a password change keeps the session and replaces the login secret", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		const cookie = await session(auth, "alice");

		const changed = await auth.changePasswordResponse(
			post("/api/profile/password", { current: PASSWORD, new: "x" }),
			"alice",
		);
		expect(changed.status).toBe(200);
		expect(await changed.json()).toEqual({ ok: true });

		expect(auth.userFromRequest(get("/", cookie))).toBe("alice");
		const oldLogin = await auth.loginResponse(
			post("/api/login", { username: "alice", password: PASSWORD }),
		);
		expect(oldLogin.status).toBe(401);
		const newLogin = await auth.loginResponse(
			post("/api/login", { username: "alice", password: "x" }),
		);
		expect(newLogin.status).toBe(200);
	});
});

describe("invitations", () => {
	test("anonymous callers get a 401 and non-admins a 403", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		const admin = await session(auth, "alice");
		await register(auth, "bob", await invite(auth, admin));
		const member = await session(auth, "bob");

		for (const respond of [
			auth.createInvitationResponse,
			auth.listInvitationsResponse,
		]) {
			const anonymous = respond(get("/api/invitations"));
			expect(anonymous.status).toBe(401);
			expect(await anonymous.text()).toBe("Authentication required\n");

			const forbidden = respond(get("/api/invitations", member));
			expect(forbidden.status).toBe(403);
			expect(await forbidden.json()).toEqual({ ok: false, error: "Forbidden" });
		}
	});

	test("an admin mints a 7-day code with its registration URL", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		const before = Date.now();
		const res = auth.createInvitationResponse(
			get("/api/invitations", await session(auth, "alice")),
		);
		expect(res.status).toBe(201);
		const body = (await res.json()) as {
			ok: boolean;
			code: string;
			expiresAt: string;
			url: string;
		};
		expect(Object.keys(body)).toEqual(["ok", "code", "expiresAt", "url"]);
		expect(body.ok).toBe(true);
		expect(body.code).toMatch(/^[0-9a-f]{32}$/);
		expect(body.url).toBe(`${ORIGIN}/register?invite=${body.code}`);
		const lifetime = Date.parse(body.expiresAt) - before;
		expect(lifetime).toBeGreaterThanOrEqual(7 * 24 * 60 * 60 * 1000);
		expect(lifetime).toBeLessThan(7 * 24 * 60 * 60 * 1000 + 5000);
	});

	test("the history lists the newest code first with who made and used it", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		const admin = await session(auth, "alice");
		const used = await invite(auth, admin);
		await register(auth, "bob", used);
		const open = await invite(auth, admin);

		const res = auth.listInvitationsResponse(get("/api/invitations", admin));
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			ok: boolean;
			invitations: Record<string, unknown>[];
		};
		expect(body.ok).toBe(true);
		expect(body.invitations.map((row) => row.code)).toEqual([open, used]);
		expect(Object.keys(body.invitations[0])).toEqual([
			"code",
			"created_at",
			"expires_at",
			"used_at",
			"created_by",
			"used_by",
			"url",
		]);
		expect(body.invitations[0]).toMatchObject({
			created_by: "alice",
			used_by: null,
			used_at: null,
			url: `${ORIGIN}/register?invite=${open}`,
		});
		expect(body.invitations[1]).toMatchObject({
			created_by: "alice",
			used_by: "bob",
		});
		expect(body.invitations[1].used_at).toBeString();
	});
});

describe("tokens", () => {
	test("device and project tokens resolve to their project", async () => {
		const auth = await newAuth();
		await register(auth, "alice");
		const projects = createProjects(auth.db);
		const project = projects.create("alice", "Alice project").id;
		const device = projects.createToken("alice", project).token;
		const own = projects.projectToken("alice", project);

		expect(auth.projectForToken(device)).toBe(project);
		expect(auth.projectForToken(own)).toBe(project);
		expect(auth.userForToken(device)).toBe("alice");
		// A project's own token names a project, not a user.
		expect(auth.userForToken(own)).toBeNull();

		for (const token of [null, "", "unknown"]) {
			expect(auth.projectForToken(token)).toBeNull();
			expect(auth.userForToken(token)).toBeNull();
		}
	});

	test("--no-auth maps every token to the local user and project", async () => {
		const auth = await createAuth({ noAuth: true, databaseFile: ":memory:" });
		expect(auth.userForToken("anything")).toBe("local");
		expect(auth.projectForToken(null)).toBe("personal-local");
	});
});

describe("OAuth callback", () => {
	const BASE_URL = "http://127.0.0.1:19999";
	const ENV_KEYS = [
		"AUTH_BASE_URL",
		"AUTH_GOOGLE_CLIENT_ID",
		"AUTH_GOOGLE_CLIENT_SECRET",
	];
	const envBackup: Record<string, string | undefined> = {};
	const originalFetch = globalThis.fetch;

	beforeEach(() => {
		for (const key of ENV_KEYS) envBackup[key] = process.env[key];
		process.env.AUTH_BASE_URL = BASE_URL;
		process.env.AUTH_GOOGLE_CLIENT_ID = "test-google-id";
		process.env.AUTH_GOOGLE_CLIENT_SECRET = "test-google-secret";
	});
	afterEach(() => {
		globalThis.fetch = originalFetch;
		for (const [key, value] of Object.entries(envBackup))
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
	});

	/** Answer the Google token and userinfo calls; `profile: null` refuses the exchange. */
	function googleAnswers(profile: Record<string, unknown> | null): void {
		globalThis.fetch = mock(async (input: unknown) => {
			const url = String(input);
			if (url.startsWith("https://oauth2.googleapis.com/token"))
				return profile
					? Response.json({ access_token: "ga" })
					: Response.json({ error: "invalid_grant" }, { status: 400 });
			if (url.startsWith("https://openidconnect.googleapis.com/v1/userinfo"))
				return Response.json(profile);
			throw new Error(`unexpected fetch: ${url}`);
		}) as unknown as typeof fetch;
	}

	function start(auth: Auth): string {
		const location = auth.oauthStartResponse("google").headers.get("location");
		return new URL(location ?? "").searchParams.get("state") ?? "";
	}

	const callback = (
		auth: Auth,
		query: string,
		headers: Record<string, string> = {},
	): Promise<Response> =>
		auth.oauthCallbackResponse(
			"google",
			new Request(`${BASE_URL}/auth/google/callback?${query}`, { headers }),
		);

	/** The login behind the session cookie a successful callback set. */
	function signedInUser(auth: Auth, res: Response): string | null {
		const pair = (res.headers.get("set-cookie") ?? "").split(";")[0];
		return auth.userFromRequest(get("/", pair));
	}

	test("a refused consent, a missing code and a failed exchange redirect to the login error", async () => {
		const auth = await newAuth();
		googleAnswers(null);
		for (const query of [
			(state: string) => `error=access_denied&state=${state}`,
			(state: string) => `state=${state}`,
			(state: string) => `code=c1&state=${state}`,
		]) {
			const res = await callback(auth, query(start(auth)));
			expect(res.status).toBe(302);
			expect(res.headers.get("location")).toBe("/login?oauth_error=1");
			expect(res.headers.get("set-cookie")).toBeNull();
		}
		expect(auth.hasUsers()).toBe(false);
	});

	test("the session cookie string differs between HTTP and forwarded HTTPS", async () => {
		const auth = await newAuth();
		googleAnswers({ sub: "g-1", email: "first-user@example.com" });

		const plain = await callback(auth, `code=c1&state=${start(auth)}`);
		expect(plain.headers.get("location")).toBe("/");
		expect(plain.headers.get("set-cookie")).toMatch(
			new RegExp(
				`^${SESSION_COOKIE}=[0-9a-f-]{36}; Path=/; HttpOnly; SameSite=Lax$`,
			),
		);

		const forwarded = await callback(auth, `code=c1&state=${start(auth)}`, {
			"x-forwarded-proto": "https",
		});
		// Pinned as emitted today: "Secure" follows without a "; " separator.
		expect(forwarded.headers.get("set-cookie")).toMatch(
			new RegExp(
				`^${SESSION_COOKIE}=[0-9a-f-]{36}; Path=/; HttpOnly; SameSite=Lax Secure$`,
			),
		);
		// The same identity signs into the same account both times.
		expect(signedInUser(auth, plain)).toBe("first-user");
		expect(signedInUser(auth, forwarded)).toBe("first-user");
	});

	test("the login falls back to provider-subject when the email cannot name it", async () => {
		const auth = await newAuth();
		await register(auth, "jituser");

		const cases: [Record<string, unknown>, string][] = [
			// no email at all
			[{ sub: "g-none" }, "google-g-none"],
			// local part shorter than three characters
			[{ sub: "g-short", email: "ab@example.com" }, "google-g-short"],
			// the cleaned local part ("jituser") is already someone else's login
			[{ sub: "g-taken", email: "jit+user@example.com" }, "google-g-taken"],
			// a usable local part keeps only letters, digits, dot, underscore, dash
			[{ sub: "g-clean", email: "new+person@example.com" }, "newperson"],
		];
		for (const [profile, login] of cases) {
			googleAnswers(profile);
			const res = await callback(auth, `code=c1&state=${start(auth)}`);
			expect(res.headers.get("location")).toBe("/");
			expect(signedInUser(auth, res)).toBe(login);
		}
	});

	test("the 1001st pending sign-in is refused", async () => {
		const auth = await newAuth();
		for (let i = 0; i < 1000; i++)
			expect(auth.oauthStartResponse("google").status).toBe(302);
		const res = auth.oauthStartResponse("google");
		expect(res.status).toBe(503);
		expect(await res.text()).toBe("Too many pending sign-ins\n");
	});
});
