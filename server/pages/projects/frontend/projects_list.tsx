/** @jsx m */
/*
 * The projects list page (TODO/01-projects.md): the user's projects with
 * their membership roles — the first of the two HTML pages of the slice.
 * Clicking a project's name opens its detail page (pages/projects_view.html
 * → /projects/<id>/) where the project is managed — rename, delete, member
 * roles, the single-use invite links and the device tokens. The same page
 * doubles as the invite-accept screen: under /projects/join/<token> it
 * shows the join card instead of the list.
 */
import { apiJson } from "@ui/api_client";
import {
    Badge,
    Button,
    Card,
    confirmDialog,
    EmptyState,
    IconButton,
    IconLink,
    Input,
    Page,
    RowActions,
    Table,
    Toolbar,
} from "@ui/components/";
import { Icon } from "@ui/components/icons";
import { i18nReady, t } from "@ui/i18n";
import { mountPage } from "@ui/util";
import m from "mithril";
import { ServerNav } from "../../../shell/nav";
import { joinTokenFromPath, ProjectJoin } from "./project_join";
import { projectViewUrl } from "./project_urls";
import "./projects.css";

type ProjectRole = "owner" | "editor" | "viewer";

interface Project {
    id: string;
    name: string;
    role: ProjectRole;
}

const state = {
    projects: undefined as Project[] | undefined,
    creating: false,
    newName: "",

    // Inline rename (overlay-style): the project row whose name is being
    // edited and the text currently typed into that row's input.
    renamingProjectId: null as string | null,
    renameValue: "",
};

const render = (): void => m.redraw();

async function loadProjects(): Promise<void> {
    try {
        const body = await apiJson<{ projects: Project[] }>("/api/projects");
        state.projects = body.projects;
        render();
    } catch {
        state.projects = state.projects ?? [];
        render();
    }
}

function createProject(): void {
    if (state.creating) return;
    const name = state.newName.trim();
    if (!name) return;
    state.creating = true;
    render();
    void apiJson<{ project: Project }>("/api/projects", {
        method: "POST",
        body: { name },
    })
        .then(({ project }) => {
            location.href = projectViewUrl(project.id);
        })
        .catch(render)
        .finally(() => {
            state.creating = false;
            render();
        });
}

function renameProject(id: string, rawName: string): void {
    const name = rawName.trim();
    if (!name) return;
    state.projects = (state.projects ?? []).map((p) =>
        p.id === id ? { ...p, name } : p,
    );
    void apiJson<{ project: Project }>(`/api/projects/${id}`, {
        method: "PATCH",
        body: { name },
    })
        .then(({ project }) => {
            state.projects = (state.projects ?? []).map((p) =>
                p.id === project.id ? project : p,
            );
            render();
        })
        .catch(() => {});
}

/** The inline name input shown in the row of the project being renamed.
 * Enter commits (by blurring), Escape cancels, blur commits. */
function projectRenameInput(projectId: string): m.Vnode {
    return (
        <input
            class="proj-rename"
            value={state.renameValue}
            oninput={(ev: Event) => {
                state.renameValue = (ev.target as HTMLInputElement).value;
            }}
            onkeydown={(ev: KeyboardEvent) => {
                if (ev.key === "Enter") {
                    (ev.target as HTMLInputElement).blur();
                } else if (ev.key === "Escape") {
                    state.renamingProjectId = null;
                    render();
                }
            }}
            onblur={() => {
                // Guard the Escape→blur race: if Escape already closed the
                // row, removing the input fires this blur and we must not
                // commit.
                if (state.renamingProjectId !== projectId) return;
                void renameProject(projectId, state.renameValue);
                state.renamingProjectId = null;
                render();
            }}
            oncreate={(v) => {
                const el = v.dom as HTMLInputElement;
                el.focus();
                el.select();
            }}
        />
    );
}

async function deleteProject(project: Project): Promise<void> {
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
        await loadProjects();
    } catch {
        render();
    }
}

const roleBadge = (role: ProjectRole): m.Vnode => {
    const kind = role === "owner" ? "on" : role === "editor" ? "warn" : "off";
    return <Badge text={t(`projects.role.${role}`)} kind={kind} />;
};

function createToolbar(): m.Vnode {
    return (
        <Toolbar label={t("projects.create_new")}>
            <Input
                target={state}
                prop="newName"
                placeholder={t("projects.new_placeholder")}
            />
            <Button
                label={t("tpl.create")}
                onclick={createProject}
                disabled={state.creating || !state.newName.trim()}
                title={
                    state.newName.trim() ? undefined : t("ui.enter_name_to_create")
                }
            />
        </Toolbar>
    );
}

function projectsCard(): m.Children {
    if (state.projects === undefined) {
        return <p class="muted">{t("mgmt.loading")}</p>;
    }
    if (state.projects.length === 0) {
        return (
            <EmptyState message={t("projects.empty")}>{createToolbar()}</EmptyState>
        );
    }
    return [
        <Table
            columns={[
                { key: "name", header: t("projects.name") },
                { key: "role", header: t("mgmt.th.role") },
            ]}
        >
            {state.projects.map((p) => (
                <tr key={p.id}>
                    <td class="proj-name">
                        {state.renamingProjectId === p.id ? (
                            projectRenameInput(p.id)
                        ) : (
                            <a class="proj-row-link" href={projectViewUrl(p.id)}>
                                {p.name}
                            </a>
                        )}
                    </td>
                    <td>{roleBadge(p.role)}</td>
                    <RowActions>
                        {p.role !== "viewer" ? (
                            <IconLink
                                href={projectViewUrl(p.id)}
                                label={t("projects.view")}
                                icon={<Icon name="view" class="role-icon" />}
                            />
                        ) : null}
                        {p.role !== "viewer" ? (
                            <IconButton
                                label={t("projects.rename")}
                                icon={<Icon name="edit" class="role-icon" />}
                                onclick={() => {
                                    state.renamingProjectId = p.id;
                                    state.renameValue = p.name;
                                    render();
                                }}
                            />
                        ) : null}
                        {p.role === "owner" ? (
                            <IconButton
                                danger
                                label={t("projects.delete")}
                                icon={<Icon name="delete" class="role-icon" />}
                                onclick={() => void deleteProject(p)}
                            />
                        ) : null}
                    </RowActions>
                </tr>
            ))}
        </Table>,
        createToolbar(),
    ];
}

let joinToken = "";
const App: m.Component = {
    oninit() {
        joinToken = joinTokenFromPath(location.pathname);
    },
    oncreate() {
        if (!joinToken) void loadProjects();
    },
    view: () => (
        <Page nav={<ServerNav active="projects" />}>
            {joinToken ? (
                m(ProjectJoin, { token: joinToken })
            ) : (
                <Card title={t("projects.title")} class="projects-list">
                    {projectsCard()}
                </Card>
            )}
        </Page>
    ),
};

void mountPage(() => t("projects.title"), App);
// Redraw once the catalogs land so the first paint is already translated
void i18nReady.then(() => m.redraw());
