import {
	clientCredentials,
	decodeUnsecuredJwtPayload,
	exchangeAuthorizationCode,
	pkceChallenge,
	stringOrNull,
} from "../base";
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
		this.config = clientCredentials("kick", clientId, clientSecret, baseUrl);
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
		const payload = await exchangeAuthorizationCode("kick", TOKEN_URL, {
			grant_type: "authorization_code",
			client_id: config.clientId,
			client_secret: config.clientSecret,
			redirect_uri: config.redirectUri,
			code,
			code_verifier: pending.codeVerifier,
		});
		const accessToken = payload.access_token;
		const claims =
			typeof accessToken === "string"
				? decodeUnsecuredJwtPayload(accessToken)
				: null;
		if (!claims) throw new Error("kick token response has no JWT access token");
		const subject = claims.sub;
		if (typeof subject !== "string" || subject.length === 0)
			throw new Error("kick token has no subject");
		const fullName = [claims.given_name, claims.family_name]
			.map((part) => stringOrNull(part) ?? "")
			.filter(Boolean)
			.join(" ");
		return {
			subject,
			email: stringOrNull(claims.email),
			displayName: fullName || stringOrNull(claims.nickname) || null,
			avatarUrl: stringOrNull(claims.picture),
			raw: claims,
		};
	}
}
