/** @jsx m */
/* The invite-links card of the project detail page (owner only). */
import { Button, Card, Select } from "@ui/components/";
import { copyText } from "@ui/dom";
import { t } from "@ui/i18n";
import m from "mithril";
import { createInvite, revokeInvite, state } from "./projects_store";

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
										onclick={() => copyText(inv.url)}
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
				<Select target={state} prop="newInviteRole" disabled={state.inviteBusy}>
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

export { invitesCard };
