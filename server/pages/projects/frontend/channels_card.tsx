/** @jsx m */
/* The channels card of the project detail page: the project's global chat
 * channel definitions — every chat widget and the overlay chat elements
 * draw from this one list. */
import { Button, Card } from "@ui/components/";
import { inputValue } from "@ui/dom";
import { t } from "@ui/i18n";
import m from "mithril";
import {
	CHANNEL_PLATFORMS,
	MAX_PROJECT_CHANNELS,
} from "../../../../shared/channel_providers/config";
import type { ProjectChannel } from "../backend/registry";
import {
	channelsDirty,
	channelsWritable,
	render,
	saveChannels,
	state,
} from "./projects_store";

/** The project's global channel definitions card: every chat widget and the
 * overlay chat elements draw from this one list. */
function channelsCard(): m.Vnode {
	const writable = channelsWritable();
	const draft = state.channelEditor;
	const full = draft.length >= MAX_PROJECT_CHANNELS;
	const setRow = (i: number, patch: Partial<ProjectChannel>): void => {
		state.channelEditor = draft.map((row, j) =>
			j === i ? { ...row, ...patch } : row,
		);
		render();
	};
	return (
		<Card title={t("projects.channels.title")}>
			<p class="muted">{t("projects.channels.hint")}</p>
			{state.channels === undefined ? (
				<p class="muted">{t("mgmt.loading")}</p>
			) : draft.length === 0 ? (
				<p class="muted">{t("projects.channels.empty")}</p>
			) : (
				<table class="dash-table">
					<thead>
						<tr>
							<th>{t("projects.channels.platform")}</th>
							<th>{t("projects.channels.channel")}</th>
							<th />
						</tr>
					</thead>
					<tbody>
						{draft.map((row, i) => (
							<tr key={i}>
								<td>
									<select
										value={row.platform}
										disabled={!writable || state.channelsBusy}
										aria-label={t("projects.channels.platform")}
										onchange={(e: Event) =>
											setRow(i, {
												platform: inputValue(e),
											})
										}
									>
										{CHANNEL_PLATFORMS.map((platform) => (
											<option key={platform} value={platform}>
												{t(`dash.widget_${platform}`)}
											</option>
										))}
									</select>
								</td>
								<td>
									<input
										value={row.channel}
										placeholder={t("projects.channels.ph")}
										aria-label={t("projects.channels.channel")}
										disabled={!writable || state.channelsBusy}
										oninput={(e: Event) =>
											setRow(i, {
												channel: inputValue(e),
											})
										}
									/>
								</td>
								<td class="right">
									{writable ? (
										<Button
											label={t("projects.channels.remove")}
											class="danger"
											disabled={state.channelsBusy}
											onclick={() => {
												state.channelEditor = draft.filter((_, j) => j !== i);
												render();
											}}
										/>
									) : null}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			)}
			{writable ? (
				<div class="actions project-card-actions">
					<Button
						label={t("projects.channels.add")}
						disabled={state.channelsBusy || full}
						onclick={() => {
							state.channelEditor = [
								...draft,
								{ platform: CHANNEL_PLATFORMS[0], channel: "" },
							];
							render();
						}}
					/>
					<Button
						label={t("ui.save")}
						disabled={state.channelsBusy || !channelsDirty()}
						onclick={saveChannels}
					/>
				</div>
			) : null}
		</Card>
	);
}

export { channelsCard };
