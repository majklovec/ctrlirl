/*
 * Invitations: admin-only minting + history of the single-use codes that gate
 * registration after the first (bootstrapped) account exists.
 */
import { randomBytes } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import type { AppDatabase } from "../db";
import { invitations, users } from "../schema";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** `<scheme>://<host>` of the request, for the registration links. */
function originOf(req: Request): string {
	const url = new URL(req.url);
	return `${url.protocol}//${url.host}`;
}

export function createInvitations(
	db: AppDatabase | null,
	/** The session user's login when they are an admin, else the 401/403 to return. */
	requireAdmin: (req: Request) => string | Response,
	unauthorized: () => Response,
) {
	/** POST /api/invitations — mint a fresh single-use invite (admin only). */
	function createInvitationResponse(req: Request): Response {
		const admin = requireAdmin(req);
		if (admin instanceof Response) return admin;
		if (!db) return unauthorized();

		const code = randomBytes(16).toString("hex");
		const expiresAt = new Date(Date.now() + INVITATION_TTL_MS).toISOString();

		// created_by selects from the acting user's row — stays raw on the
		// underlying driver.
		db.$client
			.prepare(
				"INSERT INTO invitations (code, created_by, expires_at) SELECT ?, id, ? FROM users WHERE login = ?",
			)
			.run(code, expiresAt, admin);

		return Response.json(
			{
				ok: true,
				code,
				expiresAt,
				url: `${originOf(req)}/register?invite=${code}`,
			},
			{ status: 201 },
		);
	}

	/** GET /api/invitations — the invite history, newest first (admin only).
	 * Each row carries the registration URL with the code baked in
	 * (`<origin>/register?invite=<code>`) for a one-click copy. */
	function listInvitationsResponse(req: Request): Response {
		const admin = requireAdmin(req);
		if (admin instanceof Response) return admin;
		if (!db) return unauthorized();

		const origin = originOf(req);
		const creator = alias(users, "u1");
		const consumer = alias(users, "u2");

		// The wire format keeps the snake_case column names (the profile
		// page reads them as-is).
		const rows = db
			.select({
				code: invitations.code,
				created_at: invitations.createdAt,
				expires_at: invitations.expiresAt,
				used_at: invitations.usedAt,
				created_by: creator.login,
				used_by: consumer.login,
			})
			.from(invitations)
			.leftJoin(creator, eq(creator.id, invitations.createdBy))
			.leftJoin(consumer, eq(consumer.id, invitations.usedBy))
			.orderBy(desc(invitations.id))
			.all();

		return Response.json({
			ok: true,
			invitations: rows.map((row) => ({
				...row,
				url: `${origin}/register?invite=${encodeURIComponent(row.code)}`,
			})),
		});
	}

	return { createInvitationResponse, listInvitationsResponse };
}
