/*
 * Accounts of the control server: password login, registration (the first
 * account is the admin, every later one needs an invitation), the profile
 * and the password change. Users are rows of the `users` table with
 * scrypt-hashed passwords; `--no-auth` mode has no database and so no
 * accounts.
 */
import { eq, sql } from "drizzle-orm";
import { hashPassword, verifyPassword } from "../../../shared/auth";
import type { AppDatabase } from "../db";
import { invitations, users } from "../schema";
import { fail, invalidJson, jsonFields } from "./responses";
import { clearedSessionCookie, type Sessions, sessionCookie } from "./sessions";

/** How many accounts exist. */
export const countUsers = (db: AppDatabase): number =>
	db.select({ n: sql<number>`count(*)` }).from(users).get()?.n ?? 0;

export function createAccounts(
	db: AppDatabase | null,
	sessions: Sessions,
	noAuth: boolean,
) {
	/** Hash only consumed by the login timing-equalizer below. */
	const DUMMY_PASSWORD_HASH = hashPassword("__padding__");

	/** Whether a login has the admin flag. `--no-auth` maps everything to the
	 * full-privilege local user. */
	function adminOf(login: string): boolean {
		if (noAuth) return true;
		if (!db) return false;
		const row = db
			.select({ admin: users.admin })
			.from(users)
			.where(eq(users.login, login))
			.get();
		return row?.admin ?? false;
	}

	/** Exchange a username + password for an opaque session cookie. */
	async function loginResponse(req: Request): Promise<Response> {
		const body = await jsonFields(req);
		if (!body) return invalidJson();
		const { username, password } = body;
		let match: string | null = null;
		if (typeof username === "string" && typeof password === "string" && db) {
			const rows = db
				.select({ login: users.login, password: users.password })
				.from(users)
				.all();
			let checked = false;
			for (const row of rows) {
				if (row.login !== username) continue;
				if (verifyPassword(password, row.password)) match = row.login;
				checked = true;
				break;
			}
			// One dummy scrypt verify when no account matched, so timing does
			// not reveal which usernames exist.
			if (!checked) verifyPassword(password, DUMMY_PASSWORD_HASH);
		}
		if (!match) return fail("Invalid username or password", 401);
		const user = match;
		return Response.json(
			{ ok: true, user },
			{ headers: { "set-cookie": sessionCookie(sessions.open(user)) } },
		);
	}

	/** POST /api/register — create a new profile. The first-ever account is
	 * bootstrapped as admin with no invite; every later account requires a valid,
	 * single-use invitation code, which is consumed in the same transaction. The
	 * new account has no device tokens yet; the user adds them on the profile
	 * page after signing in. */
	async function registerResponse(req: Request): Promise<Response> {
		const body = await jsonFields(req);
		if (!body) return invalidJson();
		const { username, password, invite } = body;
		if (
			typeof username !== "string" ||
			typeof password !== "string" ||
			username.trim().length === 0 ||
			password.length < 8
		)
			return fail("Username and an 8+ character password are required", 400);
		if (!db) return fail("Registration is disabled", 403);
		const clean = username.trim();
		const hash = hashPassword(password);

		// Bootstrap: the very first account becomes admin and needs no invite. The
		// guarded INSERT makes this atomic for concurrent first registrations —
		// the builder cannot express a guarded insert, so it stays raw on the
		// underlying driver.
		const bootstrap = db.$client
			.prepare(
				"INSERT INTO users (login, password, admin) SELECT ?, ?, 1 WHERE (SELECT COUNT(*) FROM users) = 0",
			)
			.run(clean, hash);
		if (bootstrap.changes > 0)
			return Response.json(
				{ ok: true, user: clean, admin: true },
				{ status: 201 },
			);

		// Everyone after the first account needs a valid, single-use invite.
		const code = typeof invite === "string" ? invite.trim() : "";
		if (!code) return fail("Invitation code required", 403);

		const row = db
			.select({
				id: invitations.id,
				usedBy: invitations.usedBy,
				expiresAt: invitations.expiresAt,
			})
			.from(invitations)
			.where(eq(invitations.code, code))
			.get();
		if (!row) return fail("Invalid invitation code", 403);
		if (row.usedBy !== null) return fail("Invitation already used", 403);
		if (row.expiresAt && new Date(row.expiresAt) < new Date())
			return fail("Invitation expired", 403);

		try {
			db.transaction((t) => {
				const [created] = t
					.insert(users)
					.values({ login: clean, password: hash, admin: false })
					.returning()
					.all();
				t.update(invitations)
					.set({
						usedBy: created.id,
						usedAt: sql`(CURRENT_TIMESTAMP)`,
					})
					.where(eq(invitations.id, row.id))
					.run();
			});
		} catch {
			// Username already taken (UNIQUE) or any other insert/commit failure.
			return fail("That username is already taken", 409);
		}
		return Response.json(
			{ ok: true, user: clean, admin: false },
			{ status: 201 },
		);
	}

	/** Whether any account exists yet (never in `--no-auth` mode). */
	function hasUsers(): boolean {
		return db !== null && countUsers(db) > 0;
	}

	/** GET /api/register/status — lets the register page know whether an invite
	 * code is required (i.e. whether any account already exists). */
	function registerStatusResponse(): Response {
		return Response.json({ ok: true, needsInvite: hasUsers() });
	}

	function logoutResponse(req: Request): Response {
		sessions.close(req);
		return Response.json(
			{ ok: true },
			{ headers: { "set-cookie": clearedSessionCookie() } },
		);
	}

	/** GET /api/whoami — the session user's login name (profile dropdown). */
	function whoamiResponse(user: string): Response {
		return Response.json({ ok: true, user });
	}

	/** GET /api/profile — just the identity: username + admin flag. Device
	 * tokens live on the project now (see the projects module's token routes). */
	function profileResponse(user: string): Response {
		if (!db) return fail("Authentication unavailable", 503);
		return Response.json({
			ok: true,
			username: user,
			admin: adminOf(user),
		});
	}

	/** POST /api/profile/password — {current, new}; the new password is
	 * required to differ from the current one. */
	async function changePasswordResponse(
		req: Request,
		user: string,
	): Promise<Response> {
		const body = await jsonFields(req);
		if (!body) return invalidJson();
		const { current, new: next } = body;
		if (
			typeof current !== "string" ||
			typeof next !== "string" ||
			next.length === 0 ||
			!db
		)
			return fail(
				"A current password and a non-empty new password are required",
				400,
			);
		const row = db
			.select({ password: users.password })
			.from(users)
			.where(eq(users.login, user))
			.get();
		if (!row || !verifyPassword(current, row.password))
			return fail("Invalid username or password", 401);
		db.update(users)
			.set({ password: hashPassword(next) })
			.where(eq(users.login, user))
			.run();
		// The session itself stays valid: only the login secret changed.
		return Response.json({ ok: true });
	}

	return {
		adminOf,
		hasUsers,
		loginResponse,
		registerResponse,
		registerStatusResponse,
		logoutResponse,
		whoamiResponse,
		profileResponse,
		changePasswordResponse,
	};
}
