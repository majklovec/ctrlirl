import { decodeUnsecuredJwtPayload, oauthFetch, pkceChallenge } from "../base";
import type {
	OAuthConfig,
	OAuthPending,
	OAuthProfile,
	OAuthProvider,
} from "../types";

/*
 * Kick (id.kick.com) — authorization code + mandatory PKCE (S256). The
 * access token is a JWT whose claims carry the profile (no userinfo API).
 */

const AUTHORIZE_URL = "https://id.kick.com/oauth/authorize";
const TOKEN_URL = "https://id.kick.com/oauth/token";

export class KickProvider implements OAuthProvider {
	readonly id = "kick";
	private config: OAuthConfig | null;

	constructor(clientId: string, clientSecret: string, baseUrl: string) {
		this.config =
			clientId && clientSecret
				? {
						provider: "kick",
						clientId,
						clientSecret,
						redirectUri: `${baseUrl}/auth/kick/callback`,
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
			response_type: "code",
			client_id: config.clientId,
			redirect_uri: config.redirectUri,
			scope: "openid profile email",
			state: pending.state,
			code_challenge: pkceChallenge(pending.codeVerifier),
			code_challenge_method: "S256",
		});
		return `${AUTHORIZE_URL}?${params}`;
	}

	async exchangeCode(
		pending: OAuthPending,
		code: string,
	): Promise<OAuthProfile> {
		const config = this.config;
		if (!config) throw new Error("kick provider not configured");
		const body = new URLSearchParams({
			grant_type: "authorization_code",
			client_id: config.clientId,
			client_secret: config.clientSecret,
			redirect_uri: config.redirectUri,
			code,
			code_verifier: pending.codeVerifier,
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
			throw new Error(`kick token exchange failed: HTTP ${res.status}`);
		const accessToken = payload["access_token"];
		const claims =
			typeof accessToken === "string"
				? decodeUnsecuredJwtPayload(accessToken)
				: null;
		if (!claims) throw new Error("kick token response has no JWT access token");
		const subject = claims["sub"];
		if (typeof subject !== "string" || subject.length === 0)
			throw new Error("kick token has no subject");
		const given =
			typeof claims["given_name"] === "string"
				? (claims["given_name"] as string)
				: "";
		const family =
			typeof claims["family_name"] === "string"
				? (claims["family_name"] as string)
				: "";
		const nickname =
			typeof claims["nickname"] === "string"
				? (claims["nickname"] as string)
				: "";
		return {
			subject,
			email:
				typeof claims["email"] === "string"
					? (claims["email"] as string)
					: null,
			displayName:
				[given, family].filter(Boolean).join(" ") || nickname || null,
			avatarUrl:
				typeof claims["picture"] === "string"
					? (claims["picture"] as string)
					: null,
			raw: claims,
		};
	}
}
