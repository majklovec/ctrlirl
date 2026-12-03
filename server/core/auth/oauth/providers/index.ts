import type { OAuthProvider } from "../types";
import { type AppleConfig, AppleProvider } from "./apple";
import { GoogleProvider } from "./google";
import { KickProvider } from "./kick";
import { TwitchProvider } from "./twitch";

/*
 * The provider registry: each provider is constructed from its env vars and
 * exposed only when fully configured (a half-configured provider is treated
 * as disabled — its routes return 404 and it never appears on the login
 * page). Secret values are read here and never logged.
 */

export type OAuthProviderMap = Map<string, OAuthProvider>;

function env(name: string): string {
	return (process.env[name] ?? "").trim();
}

/** The configured providers in canonical order (disabled ones omitted). */
export function buildProviders(): OAuthProviderMap {
	const baseUrl = env("AUTH_BASE_URL") || "http://localhost:8090";
	const providers: OAuthProvider[] = [
		new GoogleProvider(
			env("AUTH_GOOGLE_CLIENT_ID"),
			env("AUTH_GOOGLE_CLIENT_SECRET"),
			baseUrl,
		),
		new TwitchProvider(
			env("AUTH_TWITCH_CLIENT_ID"),
			env("AUTH_TWITCH_CLIENT_SECRET"),
			baseUrl,
		),
		new KickProvider(
			env("AUTH_KICK_CLIENT_ID"),
			env("AUTH_KICK_CLIENT_SECRET"),
			baseUrl,
		),
		new AppleProvider({
			clientId: env("AUTH_APPLE_CLIENT_ID"),
			teamId: env("AUTH_APPLE_TEAM_ID"),
			keyId: env("AUTH_APPLE_KEY_ID"),
			privateKeyPath: env("AUTH_APPLE_PRIVATE_KEY_PATH"),
			baseUrl,
		}),
	];
	return new Map(providers.filter((p) => p.enabled).map((p) => [p.id, p]));
}

/** The enabled provider ids, canonical order (the login page lists these). */
export function enabledProviderIds(providers: OAuthProviderMap): string[] {
	return [...providers.keys()];
}

export type { AppleConfig };
