/** @jsx m */
/* The danger card of the project detail page (owner only): deleting the
 * project removes its members, invites, tokens, dashboards and overlays. */
import { Button, Card } from "@ui/components/";
import { t } from "@ui/i18n";
import m from "mithril";
import { deleteProject } from "./projects_store";

/** The owner-only danger card at the bottom of the page: deleting the
 * project removes its members, invites, tokens, dashboards and overlays. */
function dangerCard(): m.Vnode {
	return (
		<Card title={t("projects.danger.title")}>
			<p class="muted">{t("projects.danger.hint")}</p>
			<div class="actions project-card-actions">
				<Button
					label={t("projects.delete")}
					class="danger"
					onclick={() => void deleteProject()}
				/>
			</div>
		</Card>
	);
}

export { dangerCard };
