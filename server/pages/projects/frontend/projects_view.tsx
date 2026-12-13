/** @jsx m */
/*
 * The project detail page (/projects/<id>/): the management of one project —
 * rename, delete, the member roles, the single-use invite links and the
 * device tokens. The list page (projects_list.tsx) links here per row, so
 * this is the second HTML page of the slice (pages/projects_view.html).
 * The state and the API live in projects_store.ts, one file per card.
 */
import { apiJson } from "@ui/api_client";
import { Button, Input, Page, TitleWithBack, Toolbar } from "@ui/components/";
import { i18nReady, t } from "@ui/i18n";
import { mountPage } from "@ui/util";
import m from "mithril";
import { channelsCard } from "./channels_card";
import { dangerCard } from "./danger_card";
import { invitesCard } from "./invites_card";
import { membersCard } from "./members_card";
import { PROJECTS_LIST_URL } from "./project_urls";
import { loadProject, renameProject, render, state } from "./projects_store";
import { tokensCard } from "./tokens_card";
import "./projects.css";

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
					<TitleWithBack href={PROJECTS_LIST_URL} backLabel={t("ui.back")}>
						{project?.name ?? t("projects.title")}
					</TitleWithBack>
				}
			>
				{project === undefined ? (
					<p class="muted">{t("mgmt.loading")}</p>
				) : project === null ? (
					<p class="muted">{t("projects.not_found")}</p>
				) : (
					<>
						{channelsCard()}
						{membersCard()}
						{invitesCard()}
						{tokensCard()}
						{project.role === "owner" ? dangerCard() : null}
					</>
				)}
			</Page>
		);
	},
};

void mountPage(() => t("projects.title"), App);
// Redraw once the catalogs land so the first paint is already translated
void i18nReady.then(() => m.redraw());
