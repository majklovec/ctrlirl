/** @jsx m */
/* The members card of the project detail page: roles and removal. */
import { Badge, Button, Card } from "@ui/components/";
import { inputValue } from "@ui/dom";
import { t } from "@ui/i18n";
import m from "mithril";
import type { InviteRole, ProjectRole } from "../backend/registry";
import { patchMemberRole, removeMember, state } from "./projects_store";

const roleBadge = (role: ProjectRole): m.Vnode => {
	const kind = role === "owner" ? "on" : role === "editor" ? "warn" : "off";
	return <Badge text={t(`projects.role.${role}`)} kind={kind} />;
};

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
										<span class="muted">{` (${t("projects.you")})`}</span>
									) : null}
								</td>
								<td>
									{mem.role === "owner" ? (
										roleBadge("owner")
									) : (
										<select
											value={mem.role}
											disabled={
												state.memberBusy || state.project?.role !== "owner"
											}
											onchange={(e: Event) =>
												patchMemberRole(mem, inputValue(e) as InviteRole)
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
									{state.project?.role === "owner" && mem.role !== "owner" ? (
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

export { membersCard };
