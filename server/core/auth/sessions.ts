/*
 * Opaque cookie sessions: the browser stores a session id (HttpOnly), so the
 * user token never lives in JS storage and WebSocket upgrades inherit the
 * cookie automatically. Sessions live in memory only.
 */
import { randomUUID } from "node:crypto";
import {
	cookieValue,
	SESSION_COOKIE,
	sessionClearCookie,
	sessionSetCookie,
} from "../../../shared/auth";
import { LOCAL_USER } from "../runtime";

/** The `Set-Cookie` value that stores session `id` in the browser. */
export const sessionCookie = (id: string): string =>
	sessionSetCookie(SESSION_COOKIE, id);

/** The `Set-Cookie` value that removes the session cookie. */
export const clearedSessionCookie = (): string =>
	sessionClearCookie(SESSION_COOKIE);

export interface Sessions {
	/** The user behind the request's session cookie (the local user in
	 * `--no-auth` mode); null when unauthenticated. */
	userFromRequest(req: Request): string | null;
	/** Start a session for `user` and return its id (the cookie value). */
	open(user: string): string;
	/** End the session the request carries, if any. */
	close(req: Request): void;
}

export function createSessions(noAuth: boolean): Sessions {
	const sessions = new Map<string, string>(); // session id -> user

	return {
		userFromRequest(req) {
			if (noAuth) return LOCAL_USER;
			const id = cookieValue(req, SESSION_COOKIE);
			if (!id) return null;
			return sessions.get(id) ?? null;
		},
		open(user) {
			const id = randomUUID();
			sessions.set(id, user);
			return id;
		},
		close(req) {
			const id = cookieValue(req, SESSION_COOKIE);
			if (id) sessions.delete(id);
		},
	};
}
