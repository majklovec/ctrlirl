import { Elysia } from "elysia";
import type { createFrontend } from "../../../shared/frontend";
import { faviconResponse, notFound, text } from "../../../shared/http";
import type { createAuth } from "./auth";

type Auth = Awaited<ReturnType<typeof createAuth>>;
type Frontend = Awaited<ReturnType<typeof createFrontend>>;

export function publicRoutes(auth: Auth, frontend: Frontend) {
	return (
		new Elysia({ name: "control-public" })
			.get("/healthz", () => text("ok"))
			.get("/favicon.ico", () => faviconResponse())
			.get("/login", () =>
				auth.db && !auth.hasUsers()
					? Response.redirect("/register", 302)
					: frontend.htmlResponse("login"),
			)
			.get("/register", () => frontend.htmlResponse("register"))
			.get("/assets/*", ({ request }) => {
				const path = new URL(request.url).pathname;
				const asset = frontend.assets.get(path.slice("/assets/".length));
				return asset
					? new Response(asset, {
							headers: {
								"cache-control": "public, max-age=31536000, immutable",
							},
						})
					: notFound();
			})
			.post("/api/login", ({ request }) => auth.loginResponse(request))
			.post("/api/register", ({ request }) => auth.registerResponse(request))
			.get("/api/register/status", () => auth.registerStatusResponse())
			.post("/api/logout", ({ request }) => auth.logoutResponse(request))

			/*
			 * OAuth sign-in (Kick / Apple / Google / Twitch). The provider list
			 * is env-driven: an unconfigured provider's routes 404 (the handlers
			 * check the enabled map), so nothing is exposed until its env vars
			 * are set. Callback paths match the registered redirect URIs,
			 * `${AUTH_BASE_URL}/auth/<provider>/callback`.
			 */
			.get("/auth/providers", () => auth.listOAuthProvidersResponse())
			.get("/auth/google", () => auth.oauthStartResponse("google"))
			.get("/auth/google/callback", ({ request }) =>
				auth.oauthCallbackResponse("google", request),
			)
			.get("/auth/twitch", () => auth.oauthStartResponse("twitch"))
			.get("/auth/twitch/callback", ({ request }) =>
				auth.oauthCallbackResponse("twitch", request),
			)
			.get("/auth/kick", () => auth.oauthStartResponse("kick"))
			.get("/auth/kick/callback", ({ request }) =>
				auth.oauthCallbackResponse("kick", request),
			)
			.get("/auth/apple", () => auth.oauthStartResponse("apple"))
			/* Apple sends the callback via `form_post` — it is the only POST. */
			.post("/auth/apple/callback", ({ request }) =>
				auth.oauthCallbackResponse("apple", request),
			)
	);
}
