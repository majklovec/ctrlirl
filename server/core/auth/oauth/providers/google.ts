import {
	clientCredentials,
	exchangeAuthorizationCode,
	jsonOrNull,
	oauthFetch,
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
 * Google (accounts.google.com) — authorization code + PKCE (S256). The code
 * exchange returns an ID token + access token; the profile comes from the
 * OpenID Connect userinfo endpoint (the access token alone cannot be
 * verified against a JWKS in this flow).
 */

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";

export class GoogleProvider implements OAuthProvider {
	readonly id = "google";
	private config: OAuthConfig | null;

	constructor(clientId: string, clientSecret: string, baseUrl: string) {
		this.config = clientCredentials("google", clientId, clientSecret, baseUrl);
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
			scope: "openid email profile",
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
		if (!config) throw new Error("google provider not configured");
		const payload = await exchangeAuthorizationCode("google", TOKEN_URL, {
			client_id: config.clientId,
			client_secret: config.clientSecret,
			code,
			grant_type: "authorization_code",
			redirect_uri: config.redirectUri,
			code_verifier: pending.codeVerifier,
		});
		const accessToken = payload.access_token;
		if (typeof accessToken !== "string" || accessToken.length === 0)
			throw new Error("google token response has no access token");

		const info = await oauthFetch(USERINFO_URL, {
			headers: { authorization: `Bearer ${accessToken}` },
		});
		const profile = await jsonOrNull(info);
		if (!info.ok || !profile)
			throw new Error(`google userinfo failed: HTTP ${info.status}`);
		const subject = profile.sub;
		if (typeof subject !== "string" || subject.length === 0)
			throw new Error("google profile has no subject");
		return {
			subject,
			email: stringOrNull(profile.email),
			displayName: stringOrNull(profile.name),
			avatarUrl: stringOrNull(profile.picture),
			raw: profile,
		};
	}
}
