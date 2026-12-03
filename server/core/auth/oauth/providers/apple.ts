import { readFileSync } from "node:fs";
import {
	buildAppleClientSecret,
	oauthFetch,
	pkceChallenge,
	profileFromClaims,
	verifyIdToken,
} from "../base";
import type {
	OAuthConfig,
	OAuthPending,
	OAuthProfile,
	OAuthProvider,
} from "../types";

/*
 * Sign in with Apple (appleid.apple.com) — authorization code + PKCE (S256).
 * The client secret is a short-lived RS256 JWT signed with the team's
 * private key (loaded from a .p8 file at boot, never pasted around). The
 * code exchange returns an ID token, verified against Apple's JWKS. Note:
 * Apple sends `name` and `email` only on the FIRST sign-in of a user — the
 * caller MUST persist them (the callback does).
 */

const AUTHORIZE_URL = "https://appleid.apple.com/auth/authorize";
const TOKEN_URL = "https://appleid.apple.com/auth/token";
const JWKS_URL = "https://appleid.apple.com/auth/keys";
const ISSUER = "https://appleid.apple.com";

export interface AppleConfig {
	clientId: string; // the Service ID, e.g. com.example.ctrlirl.web
	teamId: string;
	keyId: string;
	privateKeyPath: string;
	baseUrl: string;
}

function loadPrivateKey(path: string): string {
	try {
		return readFileSync(path, "utf8");
	} catch {
		throw new Error(
			`AUTH_APPLE_PRIVATE_KEY_PATH: cannot read the .p8 key at ${path}`,
		);
	}
}

export class AppleProvider implements OAuthProvider {
	readonly id = "apple";
	private config: (OAuthConfig & { privateKey: string }) | null;

	constructor(o?: AppleConfig) {
		if (
			!o ||
			!o.clientId ||
			!o.teamId ||
			!o.keyId ||
			!o.privateKeyPath ||
			!o.baseUrl
		) {
			this.config = null;
			return;
		}
		this.config = {
			provider: "apple",
			clientId: o.clientId,
			clientSecret: "", // built on demand from the signing key
			redirectUri: `${o.baseUrl}/auth/apple/callback`,
			teamId: o.teamId,
			keyId: o.keyId,
			privateKey: loadPrivateKey(o.privateKeyPath),
		};
	}

	get enabled(): boolean {
		return this.config !== null;
	}

	/** The team/key material is present (the client secret is signed per use). */
	get signingReady(): boolean {
		return this.config !== null;
	}

	buildAuthorizeUrl(pending: OAuthPending): string | null {
		const config = this.config;
		if (!config) return null;
		const params = new URLSearchParams({
			client_id: config.clientId,
			redirect_uri: config.redirectUri,
			response_type: "code",
			response_mode: "form_post",
			scope: "name email",
			state: pending.state,
			code_challenge: pkceChallenge(pending.codeVerifier),
			code_challenge_method: "S256",
			nonce: pending.nonce,
		});
		return `${AUTHORIZE_URL}?${params}`;
	}

	async clientSecret(): Promise<string> {
		const config = this.config;
		if (!config) throw new Error("apple provider not configured");
		return buildAppleClientSecret(config);
	}

	async exchangeCode(
		pending: OAuthPending,
		code: string,
	): Promise<OAuthProfile> {
		const config = this.config;
		if (!config) throw new Error("apple provider not configured");
		const body = new URLSearchParams({
			client_id: config.clientId,
			client_secret: await this.clientSecret(),
			code,
			grant_type: "authorization_code",
			redirect_uri: config.redirectUri,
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
			throw new Error(`apple token exchange failed: HTTP ${res.status}`);
		const idToken = payload["id_token"];
		if (typeof idToken !== "string" || idToken.length === 0)
			throw new Error("apple token response has no id_token");
		const claims = await verifyIdToken(
			idToken,
			JWKS_URL,
			ISSUER,
			config.clientId,
		);
		return profileFromClaims(claims["sub"], claims);
	}
}
