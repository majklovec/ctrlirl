/*
 * Projects store (TODO/01-projects.md): users, memberships with roles
 * (owner / editor / viewer) and the single-use, expiring invite links that
 * grow a project beyond its owner.
 *
 * The store is the single authority on authorization: every method takes
 * the acting user and re-checks the role in the database, so a handler
 * cannot forget a guard. All mutations run in one SQLite transaction —
 * the (project_id, user_id) primary key plus the owner invariants make a
 * project always have exactly one owner.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import type { AppDatabase } from "../../../core/db";
import {
	projectChannels as projectChannelsTable,
	projectInvites,
	projectMembers,
	projects as projectsTable,
	tokens,
	users,
} from "../../../core/schema";
import { randomBytes, randomUUID } from "node:crypto";
import { ApiError } from "../../../../shared/params";
import { parseChannelDefinitions } from "../../../../shared/channel_providers/config";
import type { ProjectRole } from "../../../core/contracts";
import { LOCAL_PROJECT_ID } from "../../../core/runtime";

export type { ProjectRole };
/** The roles an invite link can grant (never `owner`). */
export type InviteRole = "editor" | "viewer";

/** One project-global chat channel definition (a `project_channels` row). */
export interface ProjectChannel {
	platform: string;
	channel: string;
}

export interface ProjectSummary {
	id: string;
	name: string;
	/** The calling user's role in the project. */
	role: ProjectRole;
}

export interface ProjectMember {
	userId: number;
	login: string;
	role: ProjectRole;
}

/** A device token bound to a project — authenticates one device. */
export interface DeviceToken {
	id: number;
	/** The full token value — the only place it is ever returned. */
	token: string;
	createdAt: string;
}

export interface ProjectInvite {
	id: string;
	role: InviteRole;
	/** The full URL the link was created for (`<origin>/projects/join/<token>`). */
	url: string;
	createdAt: string;
	/** `null` = no expiry. */
	expiresAt: string | null;
	/** The login of the user who consumed the link, when used. */
	usedBy: string | null;
}

/** An invite link with the project it opens, as `join` and the preview read it. */
interface JoinInvite {
	id: string;
	projectId: string;
	role: InviteRole;
	expiresAt: string | null;
	usedBy: number | null;
	name: string;
}

const INVITE_ROLES: readonly InviteRole[] = ["editor", "viewer"];
// The order is the one a 403 names them in ("Requires the owner or editor role").
const ANY_MEMBER: readonly ProjectRole[] = ["owner", "editor", "viewer"];
const EDITORS: readonly ProjectRole[] = ["owner", "editor"];
const OWNER: readonly ProjectRole[] = ["owner"];
/** An invite's default lifetime: 7 days. */
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NAME_MAX = 64;

/** No user database (`--no-auth` mode): projects do not exist there. */
function noDb(): never {
	throw new ApiError("Projects require account authentication", 503);
}

function parseName(raw: unknown): string {
	if (typeof raw !== "string") throw new ApiError("name is required");
	const name = raw.trim();
	if (name.length === 0 || name.length > NAME_MAX)
		throw new ApiError(`name must be 1-${NAME_MAX} characters`);
	return name;
}

/** The link a user opens to accept an invite, for the request's origin. */
const inviteUrl = (origin: string, token: string): string =>
	`${origin}/projects/join/${token}`;

export interface Projects {
	/** Every project the user is a member of, newest first. */
	list(user: string): ProjectSummary[];
	/** The user's role in the project, `null` when not a member. */
	role(user: string, projectId: string): ProjectRole | null;
	/**
	 * The user's role in the project, throwing `ApiError` (404 for a missing
	 * project / non-member, 403 for an insufficient role). The guard entity
	 * routes run (via `ProjectAccess`) before dispatching to a store.
	 */
	requireRole(
		actor: string,
		projectId: string,
		allowed: readonly ProjectRole[],
	): ProjectRole;
	/**
	 * The default project id for a user's project-scoped request when no
	 * `?project=` override is given: the user's earliest project as a member
	 * (for pre-existing accounts, migration 0012's seeded `personal-<user id>`
	 * is the earliest and wins the tie-break). Not auto-created — it throws a
	 * 404 `ApiError` when the user has no projects, so such requests 404 (the
	 * UI then prompts them to create a project) instead of materialising one.
	 */
	personalProjectId(user: string): string;
	/** Create a project; the creator becomes its sole owner. `name` is validated. */
	create(user: string, name: unknown): ProjectSummary;
	/** Rename (owner / editor). `name` is validated. */
	rename(actor: string, projectId: string, name: unknown): ProjectSummary;
	/** Delete (owner); cascades to members and invites and device tokens. */
	remove(actor: string, projectId: string): void;
	/**
	 * The project's device tokens, oldest first (any member). Each row carries
	 * the full token value.
	 */
	listTokens(actor: string, projectId: string): DeviceToken[];
	/**
	 * Create a device token (owner/editor). Returns the row; `token` is the
	 * value to present to the device.
	 */
	createToken(actor: string, projectId: string): DeviceToken;
	/** Delete a device token (owner/editor); 404 for a missing or foreign id. */
	removeToken(actor: string, projectId: string, tokenId: string): void;
	/**
	 * The project's own token (any member): authenticates the project's
	 * overlay runtime URLs and device connections (one per project,
	 * migration 0014).
	 */
	projectToken(actor: string, projectId: string): string;
	/**
	 * Regenerate the project's token (owner/editor) — the new value; every
	 * runtime URL and device connection using the old one stops working.
	 */
	regenerateProjectToken(actor: string, projectId: string): string;
	/** The project's members, owner first, then join order (any member). */
	members(actor: string, projectId: string): ProjectMember[];
	/** Change a member's role (owner; the owner row is fixed). */
	setMemberRole(
		actor: string,
		projectId: string,
		targetUserId: number,
		role: InviteRole,
	): void;
	/** Remove a member (owner; the owner row is protected). */
	removeMember(actor: string, projectId: string, targetUserId: number): void;
	/** Mint an invite link (owner / editor; at most the creator's role). */
	createInvite(
		actor: string,
		projectId: string,
		role: InviteRole,
		origin: string,
	): ProjectInvite;
	/** The project's invite links, newest first (owner). */
	listInvites(
		actor: string,
		projectId: string,
		origin: string,
	): ProjectInvite[];
	/** Revoke an invite link (owner). */
	revokeInvite(actor: string, projectId: string, inviteId: string): void;
	/** Preview the current project name without consuming a valid invite. */
	previewInvite(user: string, token: string): { name: string };
	/**
	 * Accept an invite link: the user joins with the invite's role.
	 * Fails for a missing, used or expired link and when the user is
	 * already a member.
	 */
	join(
		user: string,
		token: string,
	): {
		id: string;
		name: string;
		role: InviteRole;
	};
	/** The project's global chat channel definitions, in stored order.
	 * Unchecked: the server's own readers (the shared widget hubs, the
	 * overlay runtime, statistics) call it. A request goes through
	 * `listChannels`. */
	channels(projectId: string): ProjectChannel[];
	/** The project's channel definitions, for a request (any member). */
	listChannels(actor: string, projectId: string): ProjectChannel[];
	/** Replace the project's channel definitions (editor / owner); the list
	 * is validated + normalized and duplicates dropped. Subscribers of
	 * `onChannelsChanged` fire after a successful write. */
	setChannels(
		actor: string,
		projectId: string,
		channels: unknown,
	): ProjectChannel[];
	/** Subscribe to channel-definition changes (widget-hub / overlay
	 * resync); the callback receives the changed project ids. */
	onChannelsChanged(cb: (projectIds: string[]) => void): () => void;
}

export function createProjects(db: AppDatabase | null): Projects {
	/** The db, or the 503 throw in `--no-auth` mode (narrows `db` to non-null). */
	const useDb = (): AppDatabase => (db ? db : noDb());

	/** Subscribers of the channel-definition changes (widget-hub / overlay resync). */
	const channelChangeSubs = new Set<(projectIds: string[]) => void>();

	const userIdOf = (login: string): number => {
		const d = useDb();
		const row = d
			.select({ id: users.id })
			.from(users)
			.where(eq(users.login, login))
			.get();
		if (!row) throw new ApiError(`Unknown user: ${login}`, 401);
		return row.id;
	};

	/** The membership row of one user in one project. */
	const memberOf = (projectId: string, userId: number) =>
		and(
			eq(projectMembers.projectId, projectId),
			eq(projectMembers.userId, userId),
		);
	/** One invite link of one project. */
	const inviteOf = (projectId: string, inviteId: string) =>
		and(
			eq(projectInvites.projectId, projectId),
			eq(projectInvites.id, inviteId),
		);
	/** One device token of one project; the id arrives as the URL's tail. */
	const tokenOf = (projectId: string, tokenId: string) =>
		and(eq(tokens.id, Number(tokenId)), eq(tokens.projectId, projectId));

	const roleRow = (userId: number, projectId: string): ProjectRole | null => {
		const row = useDb()
			.select({ role: projectMembers.role })
			.from(projectMembers)
			.where(memberOf(projectId, userId))
			.get() as { role: ProjectRole } | undefined;
		return row?.role ?? null;
	};

	/** The role of the member a role change or a removal targets (404 when absent). */
	const targetRole = (projectId: string, targetUserId: number): ProjectRole => {
		const target = useDb()
			.select({ role: projectMembers.role })
			.from(projectMembers)
			.where(memberOf(projectId, targetUserId))
			.get() as { role: ProjectRole } | undefined;
		if (!target) throw new ApiError("Member not found", 404);
		return target.role;
	};

	function validInvite(token: string): JoinInvite {
		const d = useDb();
		if (typeof token !== "string" || token === "")
			throw new ApiError("token is required");
		const invite = d
			.select({
				id: projectInvites.id,
				projectId: projectInvites.projectId,
				role: projectInvites.role,
				expiresAt: projectInvites.expiresAt,
				usedBy: projectInvites.usedBy,
				name: projectsTable.name,
			})
			.from(projectInvites)
			.innerJoin(projectsTable, eq(projectInvites.projectId, projectsTable.id))
			.where(eq(projectInvites.token, token))
			.get() as JoinInvite | undefined;
		if (!invite) throw new ApiError("Invite link not found", 404);
		if (invite.usedBy !== null)
			throw new ApiError("Invite link already used", 409);
		if (invite.expiresAt && new Date(invite.expiresAt) < new Date())
			throw new ApiError("Invite link expired", 410);
		return invite;
	}

	/**
	 * The acting user's role in the project: a uniform 404 for both a
	 * missing project and a non-member (no project existence leak), 403
	 * when the role is insufficient.
	 */
	function requireRole(
		actor: string,
		projectId: string,
		allowed: readonly ProjectRole[],
	): ProjectRole {
		const role = roleRow(userIdOf(actor), projectId);
		if (!role) throw new ApiError(`Project ${projectId} not found`, 404);
		if (!allowed.includes(role))
			throw new ApiError(`Requires the ${allowed.join(" or ")} role`, 403);
		return role;
	}

	const channelsOf = (projectId: string): ProjectChannel[] =>
		useDb()
			.select({
				platform: projectChannelsTable.platform,
				channel: projectChannelsTable.channel,
			})
			.from(projectChannelsTable)
			.where(eq(projectChannelsTable.projectId, projectId))
			.orderBy(projectChannelsTable.position)
			.all() as ProjectChannel[];

	return {
		list: (user) => {
			if (!db) return [];
			const uid = db
				.select({ id: users.id })
				.from(users)
				.where(eq(users.login, user))
				.get()?.id;
			if (uid === undefined) return [];
			return db
				.select({
					id: projectsTable.id,
					name: projectsTable.name,
					role: projectMembers.role,
				})
				.from(projectsTable)
				.innerJoin(
					projectMembers,
					eq(projectMembers.projectId, projectsTable.id),
				)
				.where(eq(projectMembers.userId, uid))
				.orderBy(desc(projectsTable.createdAt))
				.all() as ProjectSummary[];
		},

		role: (user, projectId) => {
			if (!db) return null;
			return roleRow(userIdOf(user), projectId);
		},

		requireRole: (actor, projectId, allowed) =>
			requireRole(actor, projectId, allowed),

		personalProjectId: (user) => {
			// `--no-auth` has no user rows: the synthetic local project stands in.
			if (!db) return LOCAL_PROJECT_ID;
			const d = useDb();
			const uid = userIdOf(user);
			// Default project for a request without `?project=`: the user's
			// earliest project as a member. Not auto-created — a user without
			// any project 404s (the UI offers to create one).
			const row = d
				.select({ id: projectsTable.id })
				.from(projectsTable)
				.innerJoin(
					projectMembers,
					eq(projectMembers.projectId, projectsTable.id),
				)
				.where(eq(projectMembers.userId, uid))
				.orderBy(projectsTable.createdAt, projectsTable.id)
				.limit(1)
				.get();
			if (!row) throw new ApiError(`User ${user} has no projects`, 404);
			return row.id;
		},

		create: (user, rawName) => {
			const d = useDb();
			const name = parseName(rawName);
			const id = randomUUID();
			const uid = userIdOf(user);
			d.transaction((t) => {
				t.insert(projectsTable).values({ id, name, ownerId: uid }).run();
				t.insert(projectMembers)
					.values({ projectId: id, userId: uid, role: "owner" })
					.run();
			});
			return { id, name, role: "owner" };
		},

		rename: (actor, projectId, rawName) => {
			const d = useDb();
			const role = requireRole(actor, projectId, EDITORS);
			const name = parseName(rawName);
			d.update(projectsTable)
				.set({
					name,
					updatedAt: sql`(CURRENT_TIMESTAMP)`,
				})
				.where(eq(projectsTable.id, projectId))
				.run();
			return { id: projectId, name, role };
		},

		remove: (actor, projectId) => {
			const d = useDb();
			requireRole(actor, projectId, OWNER);
			d.delete(projectsTable).where(eq(projectsTable.id, projectId)).run();
		},

		listTokens: (actor, projectId) => {
			const d = useDb();
			requireRole(actor, projectId, ANY_MEMBER);
			return d
				.select({
					id: tokens.id,
					token: tokens.token,
					createdAt: tokens.createdAt,
				})
				.from(tokens)
				.where(eq(tokens.projectId, projectId))
				.orderBy(tokens.id)
				.all();
		},

		createToken: (actor, projectId) => {
			const d = useDb();
			requireRole(actor, projectId, EDITORS);
			return d
				.insert(tokens)
				.values({
					userId: userIdOf(actor),
					token: randomBytes(24).toString("hex"),
					projectId,
				})
				.returning({
					id: tokens.id,
					token: tokens.token,
					createdAt: tokens.createdAt,
				})
				.get();
		},

		removeToken: (actor, projectId, tokenId) => {
			const d = useDb();
			requireRole(actor, projectId, EDITORS);
			// Scoped to the project: a missing or foreign id 404s.
			const existing = d
				.select({ id: tokens.id })
				.from(tokens)
				.where(tokenOf(projectId, tokenId))
				.get();
			if (!existing) throw new ApiError(`Token ${tokenId} not found`, 404);
			d.delete(tokens).where(tokenOf(projectId, tokenId)).run();
		},

		projectToken: (actor, projectId) => {
			const d = useDb();
			requireRole(actor, projectId, ANY_MEMBER);
			const row = d
				.select({ token: projectsTable.token })
				.from(projectsTable)
				.where(eq(projectsTable.id, projectId))
				.get();
			if (!row) throw new ApiError(`Project ${projectId} not found`, 404);
			return row.token;
		},

		regenerateProjectToken: (actor, projectId) => {
			const d = useDb();
			requireRole(actor, projectId, EDITORS);
			const token = randomBytes(24).toString("hex");
			d.update(projectsTable)
				.set({ token })
				.where(eq(projectsTable.id, projectId))
				.run();
			return token;
		},

		members: (actor, projectId) => {
			const d = useDb();
			requireRole(actor, projectId, ANY_MEMBER);
			// A deleted project keeps its member rows (foreign keys are not
			// enforced), so the role alone does not prove the project exists.
			const project = d
				.select({ id: projectsTable.id })
				.from(projectsTable)
				.where(eq(projectsTable.id, projectId))
				.get();
			if (!project) throw new ApiError(`Project ${projectId} not found`, 404);
			return (
				d
					.select({
						userId: users.id,
						login: users.login,
						role: projectMembers.role,
					})
					.from(projectMembers)
					.innerJoin(users, eq(users.id, projectMembers.userId))
					.where(eq(projectMembers.projectId, projectId))
					// Owners first, then by join time — a boolean expr sorts
					// DESC in SQLite (1 > 0).
					.orderBy(
						desc(sql`(project_members.role = 'owner')`),
						projectMembers.joinedAt,
					)
					.all() as ProjectMember[]
			);
		},

		setMemberRole: (actor, projectId, targetUserId, role) => {
			const d = useDb();
			if (!INVITE_ROLES.includes(role))
				throw new ApiError("role must be editor or viewer");
			requireRole(actor, projectId, OWNER);
			if (targetRole(projectId, targetUserId) === "owner")
				throw new ApiError("The owner role is fixed", 403);
			d.update(projectMembers)
				.set({ role })
				.where(memberOf(projectId, targetUserId))
				.run();
		},

		removeMember: (actor, projectId, targetUserId) => {
			const d = useDb();
			requireRole(actor, projectId, OWNER);
			if (targetRole(projectId, targetUserId) === "owner")
				throw new ApiError(
					"The owner cannot be removed — transfer it first or delete the project",
					403,
				);
			d.delete(projectMembers).where(memberOf(projectId, targetUserId)).run();
		},

		createInvite: (actor, projectId, role, origin) => {
			const d = useDb();
			if (!INVITE_ROLES.includes(role))
				throw new ApiError("role must be editor or viewer");
			const actorRole = requireRole(actor, projectId, EDITORS);
			// The invite role must not exceed the creator's: an editor can
			// only mint viewer links.
			if (actorRole === "editor" && role !== "viewer")
				throw new ApiError("Editors can create viewer links only", 403);
			const id = randomUUID();
			const token = randomBytes(24).toString("hex");
			const createdAt = new Date();
			const expiresAt = new Date(
				createdAt.getTime() + INVITE_TTL_MS,
			).toISOString();
			d.insert(projectInvites)
				.values({
					id,
					projectId,
					token,
					role,
					createdBy: userIdOf(actor),
					expiresAt,
				})
				.run();
			return {
				id,
				role,
				url: inviteUrl(origin, token),
				createdAt: createdAt.toISOString(),
				expiresAt,
				usedBy: null,
			};
		},

		listInvites: (actor, projectId, origin) => {
			const d = useDb();
			requireRole(actor, projectId, OWNER);
			const rows = d
				.select({
					id: projectInvites.id,
					token: projectInvites.token,
					role: projectInvites.role,
					createdAt: projectInvites.createdAt,
					expiresAt: projectInvites.expiresAt,
					usedBy: users.login,
				})
				.from(projectInvites)
				.leftJoin(users, eq(users.id, projectInvites.usedBy))
				.where(eq(projectInvites.projectId, projectId))
				.orderBy(desc(projectInvites.createdAt))
				.all() as (Omit<ProjectInvite, "url"> & { token: string })[];
			return rows.map((row) => ({
				id: row.id,
				role: row.role,
				url: inviteUrl(origin, row.token),
				createdAt: row.createdAt,
				expiresAt: row.expiresAt,
				usedBy: row.usedBy,
			}));
		},

		revokeInvite: (actor, projectId, inviteId) => {
			const d = useDb();
			requireRole(actor, projectId, OWNER);
			const existing = d
				.select({ id: projectInvites.id })
				.from(projectInvites)
				.where(inviteOf(projectId, inviteId))
				.get();
			if (!existing) throw new ApiError("Invite link not found", 404);
			d.delete(projectInvites).where(inviteOf(projectId, inviteId)).run();
		},

		previewInvite: (user, token) => {
			userIdOf(user);
			return { name: validInvite(token).name };
		},

		join: (user, token) => {
			const d = useDb();
			const invite = validInvite(token);
			const uid = userIdOf(user);
			if (roleRow(uid, invite.projectId))
				throw new ApiError("You are already a member", 409);
			d.transaction((t) => {
				t.insert(projectMembers)
					.values({
						projectId: invite.projectId,
						userId: uid,
						role: invite.role,
					})
					.run();
				t.update(projectInvites)
					.set({ usedBy: uid, usedAt: sql`(CURRENT_TIMESTAMP)` })
					.where(eq(projectInvites.id, invite.id))
					.run();
			});
			return {
				id: invite.projectId,
				name: invite.name,
				role: invite.role,
			};
		},

		channels: (projectId) => channelsOf(projectId),

		listChannels: (actor, projectId) => {
			requireRole(actor, projectId, ANY_MEMBER);
			return channelsOf(projectId);
		},

		setChannels: (actor, projectId, channels) => {
			const d = useDb();
			requireRole(actor, projectId, EDITORS);
			let defs: ReturnType<typeof parseChannelDefinitions>;
			try {
				defs = parseChannelDefinitions(channels);
			} catch (err) {
				throw new ApiError(
					err instanceof Error ? err.message : "Invalid channels",
					400,
				);
			}
			d.transaction((t) => {
				t.delete(projectChannelsTable)
					.where(eq(projectChannelsTable.projectId, projectId))
					.run();
				if (defs.length === 0) return;
				t.insert(projectChannelsTable)
					.values(
						defs.map((def, i) => ({
							projectId,
							platform: def.platform,
							channel: def.channel,
							position: i,
						})),
					)
					.run();
			});
			for (const cb of channelChangeSubs) cb([projectId]);
			return defs;
		},

		onChannelsChanged: (cb) => {
			channelChangeSubs.add(cb);
			return () => channelChangeSubs.delete(cb);
		},
	};
}
