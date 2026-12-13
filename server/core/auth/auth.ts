/*
 * The control server's auth object, composed from its parts: the user
 * database, cookie sessions, token lookups, accounts, invitations and the
 * OAuth sign-in flow. Everything outside this directory uses the object
 * `createAuth` returns; the parts are not imported elsewhere.
 */
import { text } from "../../../shared/http";
import { logger } from "../../logger";
import { type AppDatabase, openDatabase } from "../db";
import { countUsers, createAccounts } from "./accounts";
import { createInvitations } from "./invitations";
import { createOAuthFlow } from "./oauth_flow";
import { fail } from "./responses";
import { createSessions } from "./sessions";
import { createTokenLookup } from "./tokens";

/** Open the user database and point a fresh installation at /register. */
async function openUserDatabase(databaseFile: string): Promise<AppDatabase> {
	const db = await openDatabase(databaseFile);
	if (countUsers(db) === 0)
		logger.info(
			`The user database ${databaseFile} has no users yet — create the first account at /register`,
		);
	return db;
}

export async function createAuth({
	noAuth,
	databaseFile,
}: {
	noAuth: boolean;
	databaseFile: string;
}) {
	/** The user database (null in `--no-auth` mode): logins with scrypt-hashed
	 * passwords and the device tokens assigned to each user. */
	const db = noAuth ? null : await openUserDatabase(databaseFile);

	const sessions = createSessions(noAuth);
	const tokens = createTokenLookup(db, noAuth);
	const accounts = createAccounts(db, sessions, noAuth);

	const unauthorized = () => text("Authentication required", 401);

	/** Auth + admin guard: the session user's login, or a 401/403 Response. */
	function requireAdmin(req: Request): string | Response {
		const user = sessions.userFromRequest(req);
		if (!user) return unauthorized();
		if (!accounts.adminOf(user)) return fail("Forbidden", 403);
		return user;
	}

	const invitations = createInvitations(db, requireAdmin, unauthorized);
	const oauth = createOAuthFlow(db, sessions, noAuth);

	return {
		db,
		hasUsers: accounts.hasUsers,
		userForToken: tokens.userForToken,
		projectForToken: tokens.projectForToken,
		userFromRequest: sessions.userFromRequest,
		unauthorized,
		loginResponse: accounts.loginResponse,
		registerResponse: accounts.registerResponse,
		registerStatusResponse: accounts.registerStatusResponse,
		logoutResponse: accounts.logoutResponse,
		whoamiResponse: accounts.whoamiResponse,
		profileResponse: accounts.profileResponse,
		changePasswordResponse: accounts.changePasswordResponse,
		listInvitationsResponse: invitations.listInvitationsResponse,
		createInvitationResponse: invitations.createInvitationResponse,
		listOAuthProvidersResponse: oauth.listOAuthProvidersResponse,
		oauthStartResponse: oauth.oauthStartResponse,
		oauthCallbackResponse: oauth.oauthCallbackResponse,
	};
}
