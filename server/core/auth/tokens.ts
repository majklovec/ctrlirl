/* Device and project token lookups. */
import { eq } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { LOCAL_PROJECT_ID, LOCAL_USER } from "../runtime";
import { projects, tokens, users } from "../schema";

export function createTokenLookup(db: AppDatabase | null, noAuth: boolean) {
	/**
	 * Resolve the user for a presented device token. With `--no-auth` every
	 * connection maps to the single local user.
	 */
	function userForToken(token: string | null): string | null {
		if (noAuth) return LOCAL_USER;
		if (!token || !db) return null;
		const row = db
			.select({ login: users.login })
			.from(tokens)
			.innerJoin(users, eq(tokens.userId, users.id))
			.where(eq(tokens.token, token))
			.get();
		return row?.login ?? null;
	}

	/**
	 * Resolve the project for a presented token: a device token
	 * (`tokens.project_id`, back-filled by migration 0012) or the project's
	 * own token (`projects.token`, migration 0014 — it resolves to that
	 * project). With `--no-auth` every connection maps to the local user's
	 * Personal project so the same project-scoped code path runs. `null`
	 * when the token is unknown.
	 */
	function projectForToken(token: string | null): string | null {
		if (noAuth) return LOCAL_PROJECT_ID;
		if (!token || !db) return null;
		const row = db
			.select({ projectId: tokens.projectId })
			.from(tokens)
			.where(eq(tokens.token, token))
			.get();
		if (row?.projectId) return row.projectId;
		const project = db
			.select({ id: projects.id })
			.from(projects)
			.where(eq(projects.token, token))
			.get();
		return project?.id ?? null;
	}

	return { userForToken, projectForToken };
}
