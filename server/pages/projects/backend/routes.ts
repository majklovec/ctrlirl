/*
 * Projects routes (TODO/01-projects.md):
 *   GET    /projects/                 the projects list page (cookie auth)
 *   GET    /projects/<id>/            the project detail page (cookie auth)
 *   GET    /projects/join/<token>     the invite-accept page
 *   GET    /api/projects              the user's projects `[{id, name, role}]`
 *   POST   /api/projects              {name} → create (creator becomes owner)
 *   PATCH  /api/projects/:id          {name} → rename (owner / editor)
 *   DELETE /api/projects/:id          delete (owner)
 *   GET    /api/projects/:id/members  `[{userId, login, role}]` (any member)
 *   GET    /api/projects/:id/channels `[{platform, channel}]` (any member)
 *   PATCH  /api/projects/:id/channels {channels} → `[{platform, channel}]` (owner / editor)
 *   PATCH  /api/projects/:id/members/:userId  {role} (owner)
 *   DELETE /api/projects/:id/members/:userId  (owner; the owner row is fixed)
 *   POST   /api/projects/:id/invites  {role} → {invite} (owner / editor)
 *   GET    /api/projects/:id/invites  `[{...}]` (owner)
 *   DELETE /api/projects/:id/invites/:inviteId (owner)
 *   GET    /api/projects/join/:token  preview the project name (no consumption)
 *   POST   /api/projects/join/:token  accept an invite → {project}
 *   GET    /api/projects/:id/tokens   `[{id, token, createdAt}]` (any member)
 *   POST   /api/projects/:id/tokens   → {token} (owner / editor)
 *   DELETE /api/projects/:id/tokens/:tokenId  (owner / editor)
 *   GET    /api/projects/:id/token    → {token} the project's own token (any member)
 *   POST   /api/projects/:id/token    → {token} regenerates it (owner / editor)
 *
 * The authorization rules live in the store (backend/registry.ts); these
 * handlers only parse the request and translate its outcome into JSON.
 */
import { Elysia } from "elysia";
import { ApiError } from "../../../../shared/params";
import {
	jsonError,
	jsonRoute as run,
	notFound,
	readJsonObject,
} from "../../../core/api";
import {
	authenticatedHandler,
	authenticatedPage,
} from "../../../core/auth/authenticated";
import type { PageServices } from "../../../core/contracts";
import type { InviteRole, Projects } from "./registry";

/** `/api/projects/<id>[/<sub>[/<tail>]]` */
const PROJECT_PATH_RE =
	/^\/api\/projects\/([\w.-]{1,64})(?:\/([^/]+)(?:\/([^/]+))?)?$/;

/** The parts of a project API path; `null` when the path is not one. */
function projectPath(request: Request) {
	const match = new URL(request.url).pathname.match(PROJECT_PATH_RE);
	return match ? { id: match[1] ?? "", sub: match[2], tail: match[3] } : null;
}

/** A request to `/api/projects/<id>/<sub>[/<tail>]`. */
interface SubRequest {
	request: Request;
	user: string;
	id: string;
	tail: string | undefined;
}
/** The handlers of one HTTP method, by `<sub>`. */
type SubRoutes = Record<
	string,
	(call: SubRequest) => Response | Promise<Response>
>;

/** Run the handler of `sub`; an unknown or missing `sub` is a 404. */
const subRoute = (
	routes: SubRoutes,
	sub: string | undefined,
	call: SubRequest,
): Response | Promise<Response> =>
	sub !== undefined && Object.hasOwn(routes, sub)
		? routes[sub](call)
		: notFound();

const DONE = { body: { ok: true } };

/** A member's user id from the path: a positive integer, else `null`. */
function memberId(tail: string): number | null {
	const id = Number(tail);
	return Number.isInteger(id) && id >= 1 ? id : null;
}

/** `<scheme>://<host>` of the request: the base of the invite links. */
function origin(request: Request): string {
	const url = new URL(request.url);
	return `${url.protocol}//${url.host}`;
}

/** `GET /api/projects/<id>/<sub>` */
function readRoutes(projects: Projects): SubRoutes {
	return {
		members: ({ user, id }) =>
			run(() => ({ body: { members: projects.members(user, id) } })),
		channels: ({ user, id }) =>
			run(() => ({ body: { channels: projects.listChannels(user, id) } })),
		invites: ({ request, user, id }) =>
			run(() => ({
				body: { invites: projects.listInvites(user, id, origin(request)) },
			})),
		tokens: ({ user, id }) =>
			run(() => ({ body: { tokens: projects.listTokens(user, id) } })),
		token: ({ user, id }) =>
			run(() => ({ body: { token: projects.projectToken(user, id) } })),
	};
}

/** `POST /api/projects/<id>/<sub>` */
function createRoutes(projects: Projects): SubRoutes {
	return {
		invites: async ({ request, user, id }) => {
			const body = await readJsonObject(request);
			return run(() => {
				const invite = projects.createInvite(
					user,
					id,
					body?.role as InviteRole,
					origin(request),
				);
				return { status: 201, body: { invite } };
			});
		},
		tokens: ({ user, id }) =>
			run(() => ({
				status: 201,
				body: { token: projects.createToken(user, id) },
			})),
		token: ({ user, id }) =>
			run(() => ({
				body: { token: projects.regenerateProjectToken(user, id) },
			})),
	};
}

/** `PATCH /api/projects/<id>/<sub>[/<tail>]` */
function updateRoutes(projects: Projects): SubRoutes {
	return {
		members: async ({ request, user, id, tail }) => {
			if (!tail) return notFound();
			const uid = memberId(tail);
			// Thrown outside `run`, so this is answered as a bare 500 (the
			// removal below answers the same mistake with a JSON 400).
			if (uid === null) throw new ApiError("userId must be a positive integer");
			const body = await readJsonObject(request);
			return run(() => {
				projects.setMemberRole(user, id, uid, body?.role as InviteRole);
				return DONE;
			});
		},
		channels: async ({ request, user, id }) => {
			const body = await readJsonObject(request);
			return run(() => {
				const channels = projects.setChannels(user, id, body?.channels);
				return { body: { channels } };
			});
		},
	};
}

/** `DELETE /api/projects/<id>/<sub>/<tail>` */
function removeRoutes(projects: Projects): SubRoutes {
	return {
		members: ({ user, id, tail }) => {
			if (!tail) return notFound();
			const uid = memberId(tail);
			if (uid === null)
				return jsonError("userId must be a positive integer", 400);
			return run(() => {
				projects.removeMember(user, id, uid);
				return DONE;
			});
		},
		invites: ({ user, id, tail }) =>
			tail
				? run(() => {
						projects.revokeInvite(user, id, tail);
						return DONE;
					})
				: notFound(),
		tokens: ({ user, id, tail }) =>
			tail
				? run(() => {
						projects.removeToken(user, id, tail);
						return DONE;
					})
				: notFound(),
	};
}

export function mountProjectRoutes(
	routes: Elysia,
	s: PageServices,
	projects: Projects,
): void {
	const { auth, frontend } = s;
	const reads = readRoutes(projects);
	const creations = createRoutes(projects);
	const updates = updateRoutes(projects);
	const removals = removeRoutes(projects);

	routes
		.get("/projects/", authenticatedPage(auth, frontend, "projects_list"))
		.get("/projects/join/*", authenticatedPage(auth, frontend, "projects_list"))
		.get("/projects/:id/", authenticatedPage(auth, frontend, "projects_view"))
		.get(
			"/api/projects",
			authenticatedHandler(auth, (_request, user) =>
				run(() => ({ body: { projects: projects.list(user) } })),
			),
		)
		.post(
			"/api/projects",
			authenticatedHandler(auth, async (request, user) => {
				const body = await readJsonObject(request);
				return run(() => {
					const project = projects.create(user, body?.name);
					return { status: 201, body: { project } };
				});
			}),
		)
		.get(
			"/api/projects/*",
			authenticatedHandler(auth, (request, user) => {
				const path = projectPath(request);
				if (!path) return notFound();
				const { id, sub, tail } = path;
				// `/api/projects/join/<token>`: `id` is the literal "join" and
				// the token rides in `sub`.
				if (id === "join" && sub && !tail)
					return run(() => ({
						body: { project: projects.previewInvite(user, sub) },
					})).then((response) => {
						response.headers.set("cache-control", "no-store");
						return response;
					});
				return subRoute(reads, sub, { request, user, id, tail });
			}),
		)
		.post(
			"/api/projects/*",
			authenticatedHandler(auth, (request, user) => {
				const path = projectPath(request);
				if (!path) return notFound();
				const { id, sub, tail } = path;
				if (id === "join")
					return run(() => ({
						body: { project: projects.join(user, sub ?? "") },
					}));
				return subRoute(creations, sub, { request, user, id, tail });
			}),
		)
		.patch(
			"/api/projects/*",
			authenticatedHandler(auth, async (request, user) => {
				const path = projectPath(request);
				if (!path) return notFound();
				const { id, sub, tail } = path;
				if (!sub) {
					const body = await readJsonObject(request);
					return run(() => ({
						body: { project: projects.rename(user, id, body?.name) },
					}));
				}
				return subRoute(updates, sub, { request, user, id, tail });
			}),
		)
		.delete(
			"/api/projects/*",
			authenticatedHandler(auth, (request, user) => {
				const path = projectPath(request);
				if (!path) return notFound();
				const { id, sub, tail } = path;
				if (!sub)
					return run(() => {
						projects.remove(user, id);
						return DONE;
					});
				return subRoute(removals, sub, { request, user, id, tail });
			}),
		);
}
