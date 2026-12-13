/*
 * OAuth sign-in (Kick / Apple / Google / Twitch). Providers are enabled per
 * env vars (see ./oauth/providers); /auth/<provider> starts the flow,
 * /auth/<provider>/callback finishes it: state + PKCE are kept server-side,
 * the account is JIT-provisioned on first login and the regular session
 * cookie is set — OAuth users are plain `users` rows.
 */
import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { hashPassword } from "../../../shared/auth";
import { notFound, text } from "../../../shared/http";
import { logger } from "../../logger";
import type { AppDatabase } from "../db";
import { oauthIdentities, users } from "../schema";
import { buildProviders, enabledProviderIds } from "./oauth/providers";
import { OAuthStateStore } from "./oauth/state_store";
import type { OAuthPending, OAuthProfile, OAuthProvider } from "./oauth/types";
import { type Sessions, sessionCookie } from "./sessions";

/** The login for a freshly-provisioned OAuth account: the email local
 * part when usable, else a provider-prefixed subject. */
function deriveOAuthLogin(profile: OAuthProfile, provider: string): string {
	if (profile.email) {
		const cleaned = (profile.email.split("@")[0] ?? "").replace(
			/[^a-zA-Z0-9._-]/g,
			"",
		);
		if (cleaned.length >= 3 && cleaned.length <= 32) return cleaned;
	}
	return `${provider}-${profile.subject}`;
}

/** The login of the account with this id, `null` when it is gone. */
const loginOf = (db: AppDatabase, userId: number): string | null =>
	db
		.select({ login: users.login })
		.from(users)
		.where(eq(users.id, userId))
		.get()?.login ?? null;

/**
 * Resolve (and JIT-create) the account behind an OAuth identity: first
 * by the (provider, subject) identity row, then by the profile email
 * (links the identity to an existing account). A brand-new identity
 * creates an account — its login is derived from the email, its
 * password a random unguessable hash (OAuth accounts have no password).
 * Returns the login, `null` on failure.
 */
async function ensureOAuthUser(
	db: AppDatabase | null,
	profile: OAuthProfile,
	provider: string,
): Promise<string | null> {
	if (!db) return null;

	// 1) Identity row — the fast path for every re-login.
	const identity = db
		.select({ userId: oauthIdentities.userId })
		.from(oauthIdentities)
		.where(
			and(
				eq(oauthIdentities.provider, provider),
				eq(oauthIdentities.providerUserId, profile.subject),
			),
		)
		.get();
	if (identity) return loginOf(db, identity.userId);

	// 2) Same email as an existing account → link the identity to it.
	// The login is either the full email or its local part (a JIT account
	// created earlier from this same provider stores the local part).
	let targetId: number | null = null;
	if (profile.email) {
		const local = profile.email.split("@")[0] ?? "";
		targetId =
			db
				.select({ id: users.id })
				.from(users)
				.where(
					sql`lower(${users.login}) in (
							lower(${profile.email}), lower(${local})
						)`,
				)
				.get()?.id ?? null;
	}

	// 3) Brand-new account; derive the login (email local part, else
	//    provider-subject) and fall back when it is already taken.
	if (targetId === null) {
		let chosen = deriveOAuthLogin(profile, provider);
		const taken = db
			.select({ id: users.id })
			.from(users)
			.where(eq(users.login, chosen))
			.get();
		if (taken) chosen = `${provider}-${profile.subject}`;
		let created: { id: number };
		try {
			[created] = db
				.insert(users)
				.values({
					login: chosen,
					password: hashPassword(randomBytes(32).toString("hex")),
					admin: false,
				})
				.returning()
				.all();
		} catch {
			return null; // login collision or database failure
		}
		targetId = created.id;
	}

	// Link the identity (the profile snapshot rides along — Apple sends
	// name/email only on the first sign-in, so persist them here).
	try {
		db.insert(oauthIdentities)
			.values({
				userId: targetId,
				provider,
				providerUserId: profile.subject,
				email: profile.email,
				displayName: profile.displayName,
				avatarUrl: profile.avatarUrl,
				rawProfile: JSON.stringify(profile.raw),
			})
			.run();
	} catch {
		return null;
	}
	return loginOf(db, targetId);
}

export function createOAuthFlow(
	db: AppDatabase | null,
	sessions: Sessions,
	noAuth: boolean,
) {
	const oauthState = new OAuthStateStore();
	// `--no-auth` has no user database, so OAuth sign-in is unavailable.
	const oauthProviders: Map<string, OAuthProvider> = noAuth
		? new Map()
		: buildProviders();

	/** The enabled provider ids — the login page renders one button per id. */
	function listOAuthProvidersResponse(): Response {
		return Response.json({
			ok: true,
			providers: enabledProviderIds(oauthProviders),
		});
	}

	/**
	 * Begin a sign-in: persist state + PKCE verifier server-side and 302 to
	 * the provider's authorize page. 404 for unknown / unconfigured
	 * providers (their routes stay inert when the env vars are absent).
	 */
	function oauthStartResponse(provider: string): Response {
		const p = oauthProviders.get(provider);
		if (!p) return notFound();
		let pending: OAuthPending;
		try {
			pending = oauthState.start(provider);
		} catch (err) {
			logger.warn(`oauth ${provider}: cannot start: ${err}`);
			return text("Too many pending sign-ins", 503);
		}
		const url = p.buildAuthorizeUrl(pending);
		if (!url) return notFound();
		return Response.redirect(url, 302);
	}

	/**
	 * The callback: GET carries `code` + `state` (Twitch/Google/Kick),
	 * POST carries them as form fields (Apple's `form_post`). The state is
	 * consumed exactly once; any failure (bad state, refused consent, code
	 * exchange, provisioning) lands back on the login page with a generic
	 * `?oauth_error=` flag — the details stay in the server log.
	 */
	async function oauthCallbackResponse(
		provider: string,
		req: Request,
	): Promise<Response> {
		const failure = () => Response.redirect("/login?oauth_error=1", 302);
		const p = oauthProviders.get(provider);
		if (!p) return notFound();

		const url = new URL(req.url);
		let code: string | null = null;
		let state: string | null = null;
		if (req.method === "POST") {
			const form = await req
				.clone()
				.formData()
				.catch(() => null);
			code = form?.get("code")?.toString() ?? null;
			state = form?.get("state")?.toString() ?? null;
		} else {
			code = url.searchParams.get("code");
			state = url.searchParams.get("state");
		}

		const pending = oauthState.take(state, provider);
		if (!pending) {
			// Unknown / expired / replayed state — security-relevant; log it.
			logger.warn(
				`oauth ${provider}: callback rejected — invalid state (ip: ${
					req.headers.get("x-forwarded-for") ?? "unknown"
				})`,
			);
			return failure();
		}
		if (url.searchParams.get("error")) {
			// The user refused the consent step (the code came back as an error).
			return failure();
		}
		if (!code) {
			logger.warn(`oauth ${provider}: callback without a code`);
			return failure();
		}

		let profile: OAuthProfile;
		try {
			profile = await p.exchangeCode(pending, code);
		} catch (err) {
			logger.error(`oauth ${provider}: code exchange failed: ${err}`);
			return failure();
		}

		const login = await ensureOAuthUser(db, profile, p.id);
		if (!login) {
			logger.error(
				`oauth ${provider}: provisioning failed for ${profile.subject}`,
			);
			return failure();
		}
		const id = sessions.open(login);
		logger.info(`oauth ${provider}: signed in ${login}`);
		const proto = (
			req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "")
		).toLowerCase();
		const res = Response.redirect("/", 302);
		// "Secure" is appended without its "; " separator, as it always was
		// (pinned by test/auth_contracts.test.ts).
		res.headers.set(
			"set-cookie",
			`${sessionCookie(id)}${proto.startsWith("https") ? " Secure" : ""}`,
		);
		return res;
	}

	return {
		listOAuthProvidersResponse,
		oauthStartResponse,
		oauthCallbackResponse,
	};
}
