/*
 * Project detail page state + API (/projects/<id>/). The store owns the
 * loaded rows and the busy flags; the card views render from `state` and
 * call these actions. The row types are the backend slice's own
 * (`import type`), nothing here re-declares them.
 */
import { apiJson } from "@ui/api_client";
import { confirmDialog } from "@ui/components/";
import { t } from "@ui/i18n";
import m from "mithril";
import { setActiveProjectId } from "../../../shell/project_select";
import type {
	DeviceToken,
	InviteRole,
	ProjectChannel,
	ProjectInvite,
	ProjectMember,
	ProjectSummary,
} from "../backend/registry";
import { PROJECTS_LIST_URL } from "./project_urls";

/** The project id of the current URL (/projects/<id>/). */
function projectIdFromPath(pathname: string): string {
	const match = pathname.match(/^\/projects\/([^/]+)\/?$/);
	return match ? decodeURIComponent(match[1]) : "";
}

export const projectId = projectIdFromPath(location.pathname);

export const state = {
	me: "",
	// undefined = before /api/projects answered; null = not a member
	project: undefined as ProjectSummary | null | undefined,
	members: undefined as ProjectMember[] | undefined,
	invites: undefined as ProjectInvite[] | undefined,
	tokens: undefined as DeviceToken[] | undefined,
	memberBusy: false,

	// The new name typed for the rename toolbar.
	renameValue: "",

	newInviteRole: "viewer" as InviteRole,
	inviteBusy: false,
	revoking: false,

	tokenBusy: false,
	removingToken: false,

	// The project's own token (overlay runtime URLs, device connections).
	projectToken: "",
	projectTokenBusy: false,

	// The project's global channel definitions: `channels` is the last
	// server-confirmed list, `channelEditor` the rows being edited.
	channels: undefined as ProjectChannel[] | undefined,
	channelEditor: [] as ProjectChannel[],
	channelsBusy: false,
};

export const render = (): void => m.redraw();

/** GET /api/projects → the user's projects; find this page's project. */
export async function loadProject(): Promise<void> {
	try {
		const body = await apiJson<{ projects: ProjectSummary[] }>("/api/projects");
		const project = body.projects.find((p) => p.id === projectId);
		state.project = project ?? null;
		if (project) {
			setActiveProjectId(project.id);
			void loadDetail();
		}
		render();
	} catch {
		state.project = state.project ?? null;
		render();
	}
}

async function loadDetail(): Promise<void> {
	state.members = undefined;
	state.invites = undefined;
	state.tokens = undefined;
	state.projectToken = "";
	state.channels = undefined;
	render();
	void loadProjectToken();
	void loadChannels();
	try {
		const body = await apiJson<{ members: ProjectMember[] }>(
			`/api/projects/${projectId}/members`,
		);
		state.members = body.members;
		render();
	} catch {
		render();
	}
	void loadTokens();
	if (state.project?.role === "owner") await loadInvites();
}

/** GET /api/projects/:id/token → the project's own token (any member). */
async function loadProjectToken(): Promise<void> {
	try {
		const body = await apiJson<{ token: string }>(
			`/api/projects/${projectId}/token`,
		);
		state.projectToken = body.token;
		render();
	} catch {
		render();
	}
}

/** POST /api/projects/:id/token → a new project token (owner / editor).
 * Regenerating invalidates every runtime URL using the old one. */
export async function regenerateProjectToken(): Promise<void> {
	if (state.projectTokenBusy) return;
	const sure = await confirmDialog(
		t("projects.projectToken.regenerate_confirm"),
		{
			okLabel: t("projects.projectToken.regenerate"),
			danger: true,
		},
	);
	if (!sure) return;
	state.projectTokenBusy = true;
	render();
	void apiJson<{ token: string }>(`/api/projects/${projectId}/token`, {
		method: "POST",
	})
		.then(({ token }) => {
			state.projectToken = token;
		})
		.catch(() => {})
		.finally(() => {
			state.projectTokenBusy = false;
			render();
		});
}

/** GET /api/projects/:id/tokens → the project's device tokens (any member). */
async function loadTokens(): Promise<void> {
	try {
		const body = await apiJson<{ tokens: DeviceToken[] }>(
			`/api/projects/${projectId}/tokens`,
		);
		state.tokens = body.tokens;
		render();
	} catch {
		render();
	}
}

async function loadInvites(): Promise<void> {
	try {
		const body = await apiJson<{ invites: ProjectInvite[] }>(
			`/api/projects/${projectId}/invites`,
		);
		state.invites = body.invites;
		render();
	} catch {
		render();
	}
}

export function renameProject(): void {
	const name = state.renameValue.trim();
	if (!name || !state.project) return;
	const previous = state.project.name;
	state.project = { ...state.project, name };
	void apiJson<{ project: ProjectSummary }>(`/api/projects/${projectId}`, {
		method: "PATCH",
		body: { name },
	})
		.then(({ project }) => {
			state.project = project;
			render();
		})
		.catch(() => {
			if (state.project) state.project = { ...state.project, name: previous };
			render();
		});
}

export async function deleteProject(): Promise<void> {
	if (!state.project) return;
	const project = state.project;
	const sure = await confirmDialog(
		t("projects.delete_confirm", { name: project.name }),
		{
			okLabel: t("projects.delete"),
			danger: true,
		},
	);
	if (!sure) return;
	try {
		await apiJson(`/api/projects/${project.id}`, { method: "DELETE" });
		setActiveProjectId(null);
		location.href = PROJECTS_LIST_URL;
	} catch {
		render();
	}
}

export function patchMemberRole(member: ProjectMember, role: InviteRole): void {
	if (state.memberBusy) return;
	state.memberBusy = true;
	void apiJson(`/api/projects/${projectId}/members/${member.userId}`, {
		method: "PATCH",
		body: { role },
	})
		.then(() => {
			state.members = (state.members ?? []).map((row) =>
				row.userId === member.userId ? { ...row, role } : row,
			);
			render();
		})
		.catch(render)
		.finally(() => {
			state.memberBusy = false;
			render();
		});
}

export function removeMember(target: ProjectMember): void {
	void confirmDialog(`${target.login}`, {
		okLabel: t("projects.members.remove"),
		danger: true,
	}).then((sure) => {
		if (!sure) return;
		apiJson(`/api/projects/${projectId}/members/${target.userId}`, {
			method: "DELETE",
		})
			.then(() => {
				state.members = (state.members ?? []).filter(
					(row) => row.userId !== target.userId,
				);
				render();
			})
			.catch(render);
	});
}

export function createInvite(): void {
	if (state.inviteBusy) return;
	state.inviteBusy = true;
	render();
	void apiJson<{ invite: ProjectInvite }>(
		`/api/projects/${projectId}/invites`,
		{
			method: "POST",
			body: { role: state.newInviteRole },
		},
	)
		.then(({ invite }) => {
			state.invites = [invite, ...(state.invites ?? [])];
		})
		.catch(() => {})
		.finally(() => {
			state.inviteBusy = false;
			render();
		});
}

export function revokeInvite(invite: ProjectInvite): void {
	if (state.revoking) return;
	state.revoking = true;
	render();
	void apiJson(`/api/projects/${projectId}/invites/${invite.id}`, {
		method: "DELETE",
	})
		.then(() => {
			state.invites = (state.invites ?? []).filter(
				(row) => row.id !== invite.id,
			);
		})
		.catch(() => {})
		.finally(() => {
			state.revoking = false;
			render();
		});
}

/** POST /api/projects/:id/tokens — the response carries the full token value
 * (the only time the server returns one), so it is appended for copying. */
export function addToken(): void {
	if (state.tokenBusy) return;
	state.tokenBusy = true;
	render();
	void apiJson<{ token: DeviceToken }>(`/api/projects/${projectId}/tokens`, {
		method: "POST",
	})
		.then(({ token }) => {
			state.tokens = [...(state.tokens ?? []), token];
		})
		.catch(() => {})
		.finally(() => {
			state.tokenBusy = false;
			render();
		});
}

/** DELETE /api/projects/:id/tokens/<tokenId>, then drop the row from the list. */
export function removeToken(token: DeviceToken): void {
	if (state.removingToken) return;
	state.removingToken = true;
	render();
	void apiJson(`/api/projects/${projectId}/tokens/${token.id}`, {
		method: "DELETE",
	})
		.then(() => {
			state.tokens = (state.tokens ?? []).filter((row) => row.id !== token.id);
		})
		.catch(() => {})
		.finally(() => {
			state.removingToken = false;
			render();
		});
}

/**
 * The WebSocket endpoint devices dial into, derived from the page origin
 * (the control server serves the page and the socket on the same host).
 */
export function wsEndpointUrl(): string {
	const scheme = window.location.protocol === "https:" ? "wss" : "ws";
	return `${scheme}://${window.location.host}/device`;
}

/** GET /api/projects/:id/channels → the project's channel definitions. */
async function loadChannels(): Promise<void> {
	try {
		const body = await apiJson<{ channels: ProjectChannel[] }>(
			`/api/projects/${projectId}/channels`,
		);
		state.channels = body.channels;
		// Seed the editor draft unless the user is mid-edit.
		if (state.channelEditor.length === 0)
			state.channelEditor = body.channels.map((row) => ({ ...row }));
		render();
	} catch {
		render();
	}
}

export const channelsWritable = (): boolean =>
	state.project?.role === "owner" || state.project?.role === "editor";

/** The row being edited differs from the stored one? */
export function channelsDirty(): boolean {
	const stored = state.channels ?? [];
	const draft = state.channelEditor;
	const kept = draft.filter((row) => row.channel.trim());
	if (kept.length !== stored.length) return true;
	return kept.some(
		(row, i) =>
			row.platform !== stored[i].platform ||
			row.channel.trim() !== stored[i].channel,
	);
}

/** PATCH /api/projects/:id/channels — persist the editor draft as-is. */
export function saveChannels(): void {
	if (state.channelsBusy) return;
	state.channelsBusy = true;
	render();
	void apiJson<{ channels: ProjectChannel[] }>(
		`/api/projects/${projectId}/channels`,
		{
			method: "PATCH",
			body: {
				channels: state.channelEditor
					.filter((row) => row.channel.trim())
					.map((row) => ({
						platform: row.platform,
						channel: row.channel.trim(),
					})),
			},
		},
	)
		.then(({ channels }) => {
			state.channels = channels;
			state.channelEditor = channels.map((row) => ({ ...row }));
		})
		.catch(() => {})
		.finally(() => {
			state.channelsBusy = false;
			render();
		});
}
