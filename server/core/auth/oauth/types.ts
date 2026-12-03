/*
 * The provider-agnostic OAuth surface. Every provider (kick, apple, google,
 * twitch) implements `OAuthProvider`; the callback handler and the tests
 * work against this interface only — no provider is special-cased.
 */

/** A normalized identity the provider returned after the code exchange. */
export interface OAuthProfile {
	/** The provider's stable user id (the subject of the token). */
	subject: string;
	/** The profile email — null when the provider withholds it. */
	email: string | null;
	displayName: string | null;
	avatarUrl: string | null;
	/** The raw provider payload (kept for debugging / future linking). */
	raw: Record<string, unknown>;
}

/** Everything a provider needs to drive a sign-in. */
export interface OAuthConfig {
	provider: string;
	clientId: string;
	clientSecret: string;
	/** The exact registered redirect uri: `${baseUrl}/auth/<provider>/callback`. */
	redirectUri: string;
	/** The Apple-only signing material (unused by the other providers). */
	teamId?: string;
	keyId?: string;
	privateKey?: string;
}

/** One in-flight sign-in: the nonce + PKCE verifier bound to `state`. */
export interface OAuthPending {
	state: string;
	provider: string;
	nonce: string;
	codeVerifier: string;
	/** Epoch ms; the entry is dead after this. */
	expiresAt: number;
}

export interface OAuthProvider {
	readonly id: string;
	readonly enabled: boolean;
	/**
	 * The provider's authorize URL and the matching pending entry. Returns
	 * `null` when the provider is not configured on this server.
	 */
	buildAuthorizeUrl(pending: OAuthPending): string | null;
	/**
	 * Exchange the authorization code for a profile. Throws on any failure —
	 * the callback handler redirects to the login page with a generic error.
	 */
	exchangeCode(pending: OAuthPending, code: string): Promise<OAuthProfile>;
}
