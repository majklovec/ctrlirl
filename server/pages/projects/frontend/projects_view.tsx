/** @jsx m */
/*
 * The project detail page (/projects/<id>/): the management of one project —
 * rename, delete, the member roles, the single-use invite links and the
 * device tokens. The list page (projects_list.tsx) links here per row, so
 * this is the second HTML page of the slice (pages/projects_view.html).
 */
import { apiJson } from "@ui/api_client";
import {
    Badge,
    Button,
    Card,
    confirmDialog,
    IconButton,
    Input,
    Page,
    Select,
    TitleWithBack,
    Toolbar,
} from "@ui/components/";
import { Icon } from "@ui/components/icons";
import { i18nReady, t } from "@ui/i18n";
import { mountPage } from "@ui/util";
import m from "mithril";
import { ServerNav } from "../../../shell/nav";
import { setActiveProjectId } from "../../../shell/project_select";
import { PROJECTS_LIST_URL } from "./project_urls";
import "./projects.css";

type ProjectRole = "owner" | "editor" | "viewer";
type InviteRole = "editor" | "viewer";

interface Project {
    id: string;
    name: string;
    role: ProjectRole;
}

interface Member {
    userId: number;
    login: string;
    role: ProjectRole;
}

interface Invite {
    id: string;
    role: InviteRole;
    url: string;
    createdAt: string;
    expiresAt: string | null;
    usedBy: string | null;
}

interface DeviceToken {
    id: number;
    token: string;
    createdAt: string;
}

/** The project id of the current URL (/projects/<id>/). */
function projectIdFromPath(pathname: string): string {
    const match = pathname.match(/^\/projects\/([^/]+)\/?$/);
    return match ? decodeURIComponent(match[1]) : "";
}

const projectId = projectIdFromPath(location.pathname);

const state = {
    me: "",
    // undefined = before /api/projects answered; null = not a member
    project: undefined as Project | null | undefined,
    members: undefined as Member[] | undefined,
    invites: undefined as Invite[] | undefined,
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
};

const render = (): void => m.redraw();

/** GET /api/projects → the user's projects; find this page's project. */
async function loadProject(): Promise<void> {
    try {
        const body = await apiJson<{ projects: Project[] }>("/api/projects");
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
    render();
    void loadProjectToken();
    try {
        const body = await apiJson<{ members: Member[] }>(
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
async function regenerateProjectToken(): Promise<void> {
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
        const body = await apiJson<{ invites: Invite[] }>(
            `/api/projects/${projectId}/invites`,
        );
        state.invites = body.invites;
        render();
    } catch {
        render();
    }
}

function renameProject(): void {
    const name = state.renameValue.trim();
    if (!name || !state.project) return;
    const previous = state.project.name;
    state.project = { ...state.project, name };
    void apiJson<{ project: Project }>(`/api/projects/${projectId}`, {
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

async function deleteProject(): Promise<void> {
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

function patchMemberRole(member: Member, role: InviteRole): void {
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

function removeMember(target: Member): void {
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

function createInvite(): void {
    if (state.inviteBusy) return;
    state.inviteBusy = true;
    render();
    void apiJson<{ invite: Invite }>(`/api/projects/${projectId}/invites`, {
        method: "POST",
        body: { role: state.newInviteRole },
    })
        .then(({ invite }) => {
            state.invites = [invite, ...(state.invites ?? [])];
        })
        .catch(() => {})
        .finally(() => {
            state.inviteBusy = false;
            render();
        });
}

function copyInvite(url: string): void {
    void navigator.clipboard?.writeText(url).catch(() => {});
}

function revokeInvite(invite: Invite): void {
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
function addToken(): void {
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
function removeToken(token: DeviceToken): void {
    if (state.removingToken) return;
    state.removingToken = true;
    render();
    void apiJson(`/api/projects/${projectId}/tokens/${token.id}`, {
        method: "DELETE",
    })
        .then(() => {
            state.tokens = (state.tokens ?? []).filter(
                (row) => row.id !== token.id,
            );
        })
        .catch(() => {})
        .finally(() => {
            state.removingToken = false;
            render();
        });
}

/** Copy the token value to the clipboard (best effort, no toast). */
function copyToken(value: string): void {
    void navigator.clipboard?.writeText(value).catch(() => {});
}

/**
 * The WebSocket endpoint devices dial into, derived from the page origin
 * (the control server serves the page and the socket on the same host).
 */
function wsEndpointUrl(): string {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    return `${scheme}://${window.location.host}/device`;
}

const roleBadge = (role: ProjectRole): m.Vnode => {
    const kind = role === "owner" ? "on" : role === "editor" ? "warn" : "off";
    return <Badge text={t(`projects.role.${role}`)} kind={kind} />;
};

/** The rename toolbar: a name input + save, shown for non-viewers. */
function renameToolbar(): m.Vnode {
    return (
        <Toolbar label={t("projects.new_name")}>
            <Input
                target={state}
                prop="renameValue"
                placeholder={state.project?.name ?? ""}
            />
            <Button
                label={t("ui.save")}
                disabled={!state.renameValue.trim()}
                onclick={renameProject}
            />
        </Toolbar>
    );
}

function membersCard(): m.Vnode {
    return (
        <Card title={t("projects.members.title")}>
            {state.members === undefined ? (
                <p class="muted">{t("mgmt.loading")}</p>
            ) : (
                <table class="dash-table">
                    <thead>
                        <tr>
                            <th>{t("projects.name")}</th>
                            <th>{t("mgmt.th.role")}</th>
                            <th />
                        </tr>
                    </thead>
                    <tbody>
                        {state.members.map((mem) => (
                            <tr key={mem.userId}>
                                <td>
                                    {mem.login}
                                    {mem.login === state.me ? (
                                        <span class="muted">
                                            {` (${t("projects.you")})`}
                                        </span>
                                    ) : null}
                                </td>
                                <td>
                                    {mem.role === "owner" ? (
                                        roleBadge("owner")
                                    ) : (
                                        <select
                                            value={mem.role}
                                            disabled={
                                                state.memberBusy ||
                                                state.project?.role !== "owner"
                                            }
                                            onchange={(e: Event) =>
                                                patchMemberRole(
                                                    mem,
                                                    (
                                                        e.target as HTMLSelectElement
                                                    ).value as InviteRole,
                                                )
                                            }
                                        >
                                            <option value="editor">
                                                {t("projects.role.editor")}
                                            </option>
                                            <option value="viewer">
                                                {t("projects.role.viewer")}
                                            </option>
                                        </select>
                                    )}
                                </td>
                                <td>
                                    {state.project?.role === "owner" &&
                                    mem.role !== "owner" ? (
                                        <Button
                                            label={t("projects.members.remove")}
                                            class="danger"
                                            disabled={state.memberBusy}
                                            onclick={() => removeMember(mem)}
                                        />
                                    ) : null}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
        </Card>
    );
}

function invitesCard(): m.Children {
    if (state.project?.role !== "owner") return null;
    return (
        <Card title={t("projects.invites.title")}>
            {state.invites === undefined ? (
                <p class="muted">{t("mgmt.loading")}</p>
            ) : state.invites.length === 0 ? (
                <p class="muted">{t("projects.invites.empty")}</p>
            ) : (
                <table class="dash-table">
                    <thead>
                        <tr>
                            <th>{t("projects.invites.link")}</th>
                            <th>{t("mgmt.th.role")}</th>
                            <th>{t("invitations.expires")}</th>
                            <th />
                        </tr>
                    </thead>
                    <tbody>
                        {state.invites.map((inv) => (
                            <tr key={inv.id}>
                                <td>
                                    <code
                                        class="token-value"
                                        title={t("invitations.copy")}
                                        onclick={() => copyInvite(inv.url)}
                                    >
                                        {inv.url}
                                    </code>
                                    {inv.usedBy
                                        ? t("invitations.statusUsed", {
                                              user: inv.usedBy,
                                          })
                                        : null}
                                </td>
                                <td>{t(`projects.role.${inv.role}`)}</td>
                                <td>
                                    {inv.expiresAt
                                        ? new Date(inv.expiresAt).toLocaleString()
                                        : "—"}
                                </td>
                                <td class="right">
                                    {inv.usedBy ? null : (
                                        <Button
                                            label={t("projects.invites.revoke")}
                                            class="danger"
                                            disabled={state.revoking}
                                            onclick={() => revokeInvite(inv)}
                                        />
                                    )}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            <div class="actions project-card-actions">
                <Select
                    target={state}
                    prop="newInviteRole"
                    disabled={state.inviteBusy}
                >
                    <option value="editor">{t("projects.role.editor")}</option>
                    <option value="viewer">{t("projects.role.viewer")}</option>
                </Select>
                <Button
                    label={t("projects.invites.create")}
                    disabled={state.inviteBusy}
                    onclick={createInvite}
                />
            </div>
        </Card>
    );
}

function tokensCard(): m.Vnode {
    return (
        <Card title={t("projects.tokens.title")}>
            <p class="muted">{t("projects.projectToken.label")}:</p>
            <code
                class="token-value"
                title={t("projects.tokens.copy")}
                onclick={() => copyToken(state.projectToken)}
            >
                {state.projectToken || "…"}
            </code>
            <p class="muted">{t("projects.projectToken.hint")}</p>
            {state.project?.role !== "viewer" ? (
                <div class="actions project-token-actions">
                    <Button
                        label={t("projects.projectToken.regenerate")}
                        disabled={state.projectTokenBusy}
                        onclick={() => void regenerateProjectToken()}
                    />
                </div>
            ) : null}
            <h2>{t("projects.deviceTokens")}</h2>
            <p class="muted">{t("projects.tokens.wsEndpoint")}</p>
            <code
                class="token-value"
                title={t("projects.tokens.copy")}
                onclick={() => copyToken(wsEndpointUrl())}
            >
                {wsEndpointUrl()}
            </code>
            {state.tokens === undefined ? (
                <p class="muted">{t("mgmt.loading")}</p>
            ) : state.tokens.length === 0 ? (
                <p class="muted">{t("projects.tokens.empty")}</p>
            ) : (
                <table class="dash-table project-token-table">
                    <thead>
                        <tr>
                            <th>{t("projects.tokens.value")}</th>
                            <th>{t("invitations.created")}</th>
                            <th />
                        </tr>
                    </thead>
                    <tbody>
                        {state.tokens.map((tk) => (
                            <tr key={tk.id}>
                                <td>
                                    <code
                                        class="token-value"
                                        title={t("projects.tokens.copy")}
                                        onclick={() => copyToken(tk.token)}
                                    >
                                        {tk.token}
                                    </code>
                                </td>
                                <td>{new Date(tk.createdAt).toLocaleString()}</td>
                                <td class="right">
                                    {state.project?.role !== "viewer" ? (
                                        <Button
                                            label={t("projects.tokens.remove")}
                                            class="danger"
                                            disabled={state.removingToken}
                                            onclick={() => removeToken(tk)}
                                        />
                                    ) : null}
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            )}
            {state.project?.role !== "viewer" ? (
                <div class="actions project-card-actions">
                    <Button
                        label={t("projects.tokens.add")}
                        disabled={state.tokenBusy}
                        onclick={addToken}
                    />
                </div>
            ) : null}
        </Card>
    );
}

const App: m.Component = {
    oncreate() {
        // The session login (for the "(you)" marker in the member list).
        void apiJson<{ user?: string }>("/api/whoami")
            .then((body) => {
                state.me = body?.user ?? "";
                render();
            })
            .catch(() => {});
        void loadProject();
    },
    view: () => {
        const project = state.project;
        return (
            <Page
                title={
                    <TitleWithBack
                        href={PROJECTS_LIST_URL}
                        backLabel={t("ui.back")}
                    >
                        {project?.name ?? t("projects.title")}
                    </TitleWithBack>
                }
                nav={<ServerNav active="projects" />}
                headerRight={
                    project?.role === "owner" ? (
                        <IconButton
                            danger
                            label={t("projects.delete")}
                            icon={<Icon name="delete" class="role-icon" />}
                            onclick={() => void deleteProject()}
                        />
                    ) : null
                }
            >
                {project === undefined ? (
                    <p class="muted">{t("mgmt.loading")}</p>
                ) : project === null ? (
                    <p class="muted">{t("projects.not_found")}</p>
                ) : (
                    <>
                        {project.role !== "viewer" ? renameToolbar() : null}
                        {membersCard()}
                        {invitesCard()}
                        {tokensCard()}
                    </>
                )}
            </Page>
        );
    },
};

void mountPage(() => t("projects.title"), App);
// Redraw once the catalogs land so the first paint is already translated
void i18nReady.then(() => m.redraw());
