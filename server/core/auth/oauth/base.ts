import { createHash, createPublicKey, sign, verify } from "node:crypto";

/*
 * Shared OAuth plumbing: outbound HTTP with timeouts, the PKCE challenge,
 * unsecured JWT decoding (the token *payload*), and JWKS signature
 * verification for the providers whose tokens are ID tokens (Apple, and
 * Google when configured to return one).
 */

import type { OAuthConfig, OAuthProfile } from "./types";

export const OAUTH_HTTP_TIMEOUT_MS = 15_000;

/** The `code_challenge` for a PKCE verifier (S256, base64url, no padding). */
export function pkceChallenge(verifier: string): string {
	return createHash("sha256")
		.update(verifier)
		.digest("base64")
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

/**
 * An outbound `fetch` pinned to a timeout — Bun's fetch does not guarantee
 * redirect handling parity with Node, so callers pass `redirect` explicitly.
 */
export async function oauthFetch(
	url: string,
	init?: RequestInit,
): Promise<Response> {
	return fetch(url, {
		redirect: "follow",
		...init,
		signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
	});
}

/** `value` when it is a string, else `null` — provider payloads are untyped. */
export const stringOrNull = (value: unknown): string | null =>
	typeof value === "string" ? value : null;

/** The parsed JSON body of a provider response, `null` when it is not JSON. */
export async function jsonOrNull<T = Record<string, unknown>>(
	res: Response,
): Promise<T | null> {
	return (await res.json().catch(() => null)) as T | null;
}

/**
 * The config of a provider that authenticates with a client id + secret;
 * `null` unless both are set (the provider is then disabled).
 */
export function clientCredentials(
	provider: string,
	clientId: string,
	clientSecret: string,
	baseUrl: string,
): OAuthConfig | null {
	return clientId && clientSecret
		? {
				provider,
				clientId,
				clientSecret,
				redirectUri: `${baseUrl}/auth/${provider}/callback`,
			}
		: null;
}

/**
 * POST an authorization-code grant to the provider's token endpoint and
 * return its JSON payload. `params` are sent in the order given.
 */
export async function exchangeAuthorizationCode(
	provider: string,
	tokenUrl: string,
	params: Record<string, string>,
): Promise<Record<string, unknown>> {
	const res = await oauthFetch(tokenUrl, {
		method: "POST",
		headers: { "content-type": "application/x-www-form-urlencoded" },
		body: new URLSearchParams(params),
	});
	const payload = await jsonOrNull(res);
	if (!res.ok || !payload)
		throw new Error(`${provider} token exchange failed: HTTP ${res.status}`);
	return payload;
}

/**
 * Decode a JWT payload WITHOUT verifying it (the token endpoint responses of
 * Kick and Twitch embed profile data in the access token). Returns the
 * decoded claims or `null` when the string is not a three-segment JWT.
 */
export function decodeUnsecuredJwtPayload(
	token: string,
): Record<string, unknown> | null {
	const parts = token.split(".");
	if (parts.length !== 3) return null;
	try {
		const payload = JSON.parse(
			Buffer.from(parts[1], "base64url").toString("utf8"),
		) as Record<string, unknown>;
		return typeof payload === "object" && payload !== null ? payload : null;
	} catch {
		return null;
	}
}

/**
 * Verify an ID-token JWT against the issuer's JWKS `jwks_uri`: checks the
 * signature (RS256 via the public key), `iss`, `aud` and `exp`, and returns
 * the claims. Throws on any failure — the caller treats it as an invalid
 * token. The key is looked up by the `kid` header (or the only key).
 */
export async function verifyIdToken(
	token: string,
	jwksUri: string,
	issuer: string,
	audience: string,
	extraIssuer?: string,
): Promise<Record<string, unknown>> {
	const parts = token.split(".");
	if (parts.length !== 3)
		throw new Error("malformed token: expected three segments");
	let header: { kid?: string; alg?: string };
	let claims: Record<string, unknown>;
	try {
		header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
		claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
	} catch {
		throw new Error("malformed token: non-JSON segments");
	}
	const signature = Buffer.from(parts[2], "base64url");
	const signingInput = `${parts[0]}.${parts[1]}`;

	const jwks = (await (await oauthFetch(jwksUri)).json()) as {
		keys?: unknown;
	};
	if (!Array.isArray(jwks.keys) || jwks.keys.length === 0)
		throw new Error("JWKS contained no keys");
	const key =
		jwks.keys.find((k) => (k as { kid?: string }).kid === header.kid) ??
		(jwks.keys.length === 1 ? jwks.keys[0] : undefined);
	if (!key) throw new Error("JWKS key not found for token kid");
	// JWS verification takes a PEM key string in `key.key`; JWKs go through
	// a KeyObject first.
	const pem = createPublicKey({
		key: { ...(key as Record<string, unknown>), kty: "RSA" },
		format: "jwk",
	}).export({ type: "spki", format: "pem" });
	const ok = verify("sha256", signingInput, { key: pem }, signature);
	if (!ok) throw new Error("token signature verification failed");

	const { iss, aud, exp } = claims;
	const issOk =
		iss === issuer || (extraIssuer !== undefined && iss === extraIssuer);
	const audOk = Array.isArray(aud) ? aud.includes(audience) : aud === audience;
	if (!issOk) throw new Error("token issuer mismatch");
	if (!audOk) throw new Error("token audience mismatch");
	if (typeof exp !== "number" || exp * 1000 <= Date.now())
		throw new Error("token expired");
	return claims;
}

/** Extract a profile from JWT claims (ID-token providers). */
export function profileFromClaims(
	subject: unknown,
	claims: Record<string, unknown>,
): OAuthProfile {
	if (typeof subject !== "string" || subject.length === 0)
		throw new Error("token has no subject");
	return {
		subject,
		email: stringOrNull(claims.email),
		displayName: stringOrNull(claims.name),
		avatarUrl: stringOrNull(claims.picture),
		raw: claims,
	};
}

/** The Apple client secret is a short-lived signed JWT carrying team + key. */
export function buildAppleClientSecret(config: OAuthConfig): string {
	const header = base64urlJson({ alg: "RS256", typ: "JWT" });
	const now = Math.floor(Date.now() / 1000);
	const payload = base64urlJson({
		iss: config.teamId ?? "",
		sub: config.clientId,
		aud: "https://appleid.apple.com",
		exp: now + 3600,
		iat: now,
	});
	const signature = signRS256(`${header}.${payload}`, config.privateKey ?? "");
	return `${header}.${payload}.${signature}`;
}

function signRS256(signingInput: string, privateKey: string): string {
	// Node's RSA signing takes the digest name (RSASSA-PKCS1-v1_5 + SHA-256
	// is the "RS256" of JWS terminology).
	return sign("sha256", Buffer.from(signingInput), {
		key: privateKey,
		dsaEncoding: "ieee-p1363",
	}).toString("base64url");
}

/** Encode an object as a URL-safe (unpadded) base64 JSON segment. */
export function base64urlJson(obj: unknown): string {
	return Buffer.from(JSON.stringify(obj)).toString("base64url");
}
