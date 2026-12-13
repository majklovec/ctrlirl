/*
 * HTTP contracts of the control server's public and account routes: the
 * redirects and 401s an unauthenticated request gets, the first-run
 * register redirect, logout, the OAuth provider list and the not-found
 * fallbacks.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	api,
	type ControlServer,
	registerAndLogin,
	startControlServer,
} from "./fixtures/control_server";

const PASSWORD = "password-1234";

describe("a fresh control server (no accounts)", () => {
	let server: ControlServer;
	beforeAll(async () => {
		server = await startControlServer();
	});
	afterAll(() => server?.stop());

	test("the login page and every protected page lead to registration", async () => {
		const login = await api(server.baseUrl, "/login");
		expect(login.status).toBe(302);
		expect(login.headers.get("location")).toBe("/register");

		for (const [path, next] of [
			["/", "%2F"],
			["/dashboards/?tab=1", "%2Fdashboards%2F%3Ftab%3D1"],
			["/no/such/page", "%2Fno%2Fsuch%2Fpage"],
		]) {
			const res = await api(server.baseUrl, path);
			expect(res.status).toBe(302);
			expect(res.headers.get("location")).toBe(`/register?next=${next}`);
		}

		const register = await api(server.baseUrl, "/register");
		expect(register.status).toBe(200);
		expect(register.headers.get("content-type")).toContain("text/html");
	});

	test("API calls without a session are a plain-text 401", async () => {
		for (const [path, method] of [
			["/api/whoami", "GET"],
			["/api/profile", "GET"],
			["/api/invitations", "GET"],
			["/api/profile/password", "POST"],
			["/no/such/endpoint", "POST"],
		]) {
			const res = await api(server.baseUrl, path, { method });
			expect(res.status).toBe(401);
			expect(await res.text()).toBe("Authentication required\n");
		}
	});

	test("public endpoints answer without a session", async () => {
		const health = await api(server.baseUrl, "/healthz");
		expect(await health.text()).toBe("ok\n");

		const status = await api(server.baseUrl, "/api/register/status");
		expect(await status.json()).toEqual({ ok: true, needsInvite: false });

		const providers = await api(server.baseUrl, "/auth/providers");
		expect(providers.status).toBe(200);
		expect(await providers.json()).toEqual({ ok: true, providers: [] });

		const unconfigured = await api(server.baseUrl, "/auth/google");
		expect(unconfigured.status).toBe(404);
		expect(await unconfigured.text()).toBe("Not found\n");

		const asset = await api(server.baseUrl, "/assets/no-such-file.js");
		expect(asset.status).toBe(404);
		expect(await asset.text()).toBe("Not found\n");
	});
});

describe("a control server with an account", () => {
	let server: ControlServer;
	let cookie: string;
	beforeAll(async () => {
		server = await startControlServer();
		cookie = await registerAndLogin(server.baseUrl, "alice", PASSWORD);
	});
	afterAll(() => server?.stop());

	test("protected pages send an anonymous browser to the login page", async () => {
		const login = await api(server.baseUrl, "/login");
		expect(login.status).toBe(200);
		expect(login.headers.get("content-type")).toContain("text/html");

		const profile = await api(server.baseUrl, "/profile");
		expect(profile.status).toBe(302);
		expect(profile.headers.get("location")).toBe("/login?next=%2Fprofile");

		const status = await api(server.baseUrl, "/api/register/status");
		expect(await status.json()).toEqual({ ok: true, needsInvite: true });
	});

	test("a session reaches the account pages and API", async () => {
		const page = await api(server.baseUrl, "/profile", { cookie });
		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toContain("text/html");

		const whoami = await api(server.baseUrl, "/api/whoami", { cookie });
		expect(await whoami.json()).toEqual({ ok: true, user: "alice" });

		const profile = await api(server.baseUrl, "/api/profile", { cookie });
		expect(await profile.json()).toEqual({
			ok: true,
			username: "alice",
			admin: true,
		});

		const invitations = await api(server.baseUrl, "/api/invitations", {
			cookie,
		});
		expect(await invitations.json()).toEqual({ ok: true, invitations: [] });

		const minted = await api(server.baseUrl, "/api/invitations", {
			method: "POST",
			cookie,
		});
		expect(minted.status).toBe(201);
	});

	test("an unknown path is a plain-text 404 for a session", async () => {
		for (const method of ["GET", "POST"]) {
			const res = await api(server.baseUrl, "/no/such/page", {
				method,
				cookie,
			});
			expect(res.status).toBe(404);
			expect(await res.text()).toBe("Not found\n");
		}
	});

	test("logout clears the cookie and ends the session", async () => {
		const session = await registerSecondSession();
		const logout = await api(server.baseUrl, "/api/logout", {
			method: "POST",
			cookie: session,
		});
		expect(logout.status).toBe(200);
		expect(await logout.json()).toEqual({ ok: true });
		expect(logout.headers.get("set-cookie")).toBe(
			"srtla_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
		);

		const after = await api(server.baseUrl, "/api/whoami", { cookie: session });
		expect(after.status).toBe(401);
		// The other session of the same account is untouched.
		const other = await api(server.baseUrl, "/api/whoami", { cookie });
		expect(other.status).toBe(200);
	});

	/** A second login of the same account, so logging it out leaves `cookie` valid. */
	async function registerSecondSession(): Promise<string> {
		const login = await api(server.baseUrl, "/api/login", {
			body: { username: "alice", password: PASSWORD },
		});
		expect(login.status).toBe(200);
		return (login.headers.get("set-cookie") ?? "").split(";")[0];
	}
});
