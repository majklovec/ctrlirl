import { oauthFetch } from "../base";
import type {
	OAuthConfig,
	OAuthPending,
	OAuthProfile,
	OAuthProvider,
} from "../types";

/*
 * Twitch (id.twitch.tv) — authorization code (no PKCE support; `state` is
 * always sent). The token exchange runs with the standard form body; the
 * Helix user lookup needs the `Client-Id` header. `user:read:email` makes
 * the email present in the user object (the user may still decline it at
 * consent time, in which case it is absent).
 */

const AUTHORIZE_URL = "https://id.twitch.tv/oauth2/authorize";
const TOKEN_URL = "https://id.twitch.tv/oauth2/token";
const HELIX_USERS_URL = "https://api.twitch.tv/helix/users";

export class TwitchProvider implements OAuthProvider {
	readonly id = "twitch";
	private config: OAuthConfig | null;

	constructor(clientId: string, clientSecret: string, baseUrl: string) {
		this.config =
			clientId && clientSecret
				? {
						provider: "twitch",
						clientId,
						clientSecret,
						redirectUri: `${baseUrl}/auth/twitch/callback`,
					}
				: null;
	}

	get enabled(): boolean {
		return this.config !== null;
	}

	buildAuthorizeUrl(pending: OAuthPending): string | null {
		const config = this.config;
		if (!config) return null;
		const params = new URLSearchParams({
			client_id: config.clientId,
			redirect_uri: config.redirectUri,
			response_type: "code",
			scope: "user:read:email",
			state: pending.state,
		});
		return `${AUTHORIZE_URL}?${params}`;
	}

	async exchangeCode(
		_pending: OAuthPending,
		code: string,
	): Promise<OAuthProfile> {
		const config = this.config;
		if (!config) throw new Error("twitch provider not configured");
		const body = new URLSearchParams({
			client_id: config.clientId,
			client_secret: config.clientSecret,
			code,
			redirect_uri: config.redirectUri,
			grant_type: "authorization_code",
		});
		const res = await oauthFetch(TOKEN_URL, {
			method: "POST",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body,
		});
		const payload = (await res.json().catch(() => null)) as Record<
			string,
			unknown
		> | null;
		if (!res.ok || !payload)
			throw new Error(`twitch token exchange failed: HTTP ${res.status}`);
		const accessToken = payload["access_token"];
		if (typeof accessToken !== "string" || accessToken.length === 0)
			throw new Error("twitch token response has no access token");

		const users = await oauthFetch(HELIX_USERS_URL, {
			headers: {
				"client-id": config.clientId,
				authorization: `Bearer ${accessToken}`,
			},
		});
		const helix = (await users.json().catch(() => null)) as {
			data?: unknown;
		} | null;
		if (
			!users.ok ||
			!helix ||
			!Array.isArray(helix.data) ||
			helix.data.length === 0
		)
			throw new Error(`twitch user lookup failed: HTTP ${users.status}`);
		const user = helix.data[0] as Record<string, unknown>;
		const id = user["id"];
		if (typeof id !== "string" || id.length === 0)
			throw new Error("twitch user object has no id");
		return {
			subject: id,
			email:
				typeof user["email"] === "string" ? (user["email"] as string) : null,
			displayName:
				typeof user["display_name"] === "string"
					? (user["display_name"] as string)
					: null,
			avatarUrl:
				typeof user["profile_image_url"] === "string"
					? (user["profile_image_url"] as string)
					: null,
			raw: user,
		};
	}
}
