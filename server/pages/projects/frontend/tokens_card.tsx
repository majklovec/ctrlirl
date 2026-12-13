/** @jsx m */
/* The tokens card of the project detail page: the project token, the
 * WebSocket endpoint and the device tokens. */
import { Button, Card } from "@ui/components/";
import { copyText } from "@ui/dom";
import { t } from "@ui/i18n";
import m from "mithril";
import {
	addToken,
	regenerateProjectToken,
	removeToken,
	state,
	wsEndpointUrl,
} from "./projects_store";

function tokensCard(): m.Vnode {
	return (
		<Card title={t("projects.tokens.title")}>
			<h3>{t("projects.projectToken.label")}</h3>
			<code
				class="token-value"
				title={t("projects.tokens.copy")}
				onclick={() => copyText(state.projectToken)}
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

			<h3>{t("projects.deviceTokens")}</h3>
			<p class="muted">{t("projects.tokens.wsEndpoint")}</p>
			<code
				class="token-value"
				title={t("projects.tokens.copy")}
				onclick={() => copyText(wsEndpointUrl())}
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
										onclick={() => copyText(tk.token)}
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

export { tokensCard };
