import { Elysia } from "elysia";
import type { Auth, Frontend } from "../contracts";
import { authenticatedHandler } from "./authenticated";

export function accountRoutes(auth: Auth, frontend: Frontend) {
	return new Elysia({ name: "control-account" })
		.get(
			"/profile",
			// Spelled out: test/pages.test.ts finds the shell pages by scanning
			// core for htmlResponse("<page>").
			authenticatedHandler(auth, () => frontend.htmlResponse("profile")),
		)
		.get(
			"/api/whoami",
			authenticatedHandler(auth, (_request, user) => auth.whoamiResponse(user)),
		)
		.get(
			"/api/profile",
			authenticatedHandler(auth, (_request, user) =>
				auth.profileResponse(user),
			),
		)
		.post(
			"/api/profile/password",
			authenticatedHandler(auth, (request, user) =>
				auth.changePasswordResponse(request, user),
			),
		)
		.get(
			"/api/invitations",
			authenticatedHandler(auth, (request) =>
				auth.listInvitationsResponse(request),
			),
		)
		.post(
			"/api/invitations",
			authenticatedHandler(auth, (request) =>
				auth.createInvitationResponse(request),
			),
		);
}
