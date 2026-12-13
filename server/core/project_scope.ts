/*
 * Project-scoping guards shared by every project-scoped page (devices,
 * dashboards, overlays, assets). A route resolves the target project — the
 * `?project=` query param, else the requesting user's Personal project (a
 * 404 when they have none) — and enforces the requested roles through the
 * "projectAccess" capability before dispatching to its store. Stores take the
 * resolved project id and scope their queries to it without doing auth
 * themselves.
 */
import { projectParam } from "../../shared/project_param";
import type { ProjectAccess, ProjectRole } from "./contracts";

/** Every member may read a project's entities. */
export const READ_ROLES = ["viewer", "editor", "owner"] as const;
/** Changing them needs the editor or owner role. */
export const EDIT_ROLES = ["editor", "owner"] as const;

/** The roles a request needs by its method: a GET reads, anything else edits. */
export const rolesForMethod = (method: string): readonly ProjectRole[] =>
	method === "GET" ? READ_ROLES : EDIT_ROLES;

/**
 * The project a request targets: `?project=`, else the user's Personal
 * project — a 404 `ApiError` when they have none.
 */
export function requestedProject(
	access: ProjectAccess,
	url: URL,
	user: string,
): string {
	return projectParam(url) ?? access.personalProjectId(user);
}

/**
 * Resolve the project a request targets and enforce the requested roles —
 * throwing `ApiError` on a missing project / non-member / insufficient role,
 * so the caller continues only when authorized and scopes its store calls to
 * the returned project id.
 */
export function scopedProject(
	access: ProjectAccess,
	url: URL,
	user: string,
	roles: readonly ProjectRole[],
): string {
	const projectId = requestedProject(access, url, user);
	access.requireRole(user, projectId, roles);
	return projectId;
}
