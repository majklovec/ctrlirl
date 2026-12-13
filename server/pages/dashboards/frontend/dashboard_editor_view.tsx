/** @jsx m */
/* The view of the dashboard grid page (view/edit), split out of
 * dashboard_editor.tsx: the page frame with its title, edit-mode nav
 * (colour picker + Edit/Done toggle) and header (save indicator +
 * fullscreen button), and the body (the add bar over the live grid).
 * The state and the behaviour live in dashboard_editor_store.ts. */
import {
	Button,
	IconButton,
	Page,
	TitleWithBack,
	Toast,
} from "@ui/components/";
import { Icon } from "@ui/components/icons";
import { inputValue } from "@ui/dom";
import { t } from "@ui/i18n";
import m from "mithril";
import type { ServerDashboard } from "../../../../shared/contracts/wire";
import { DEFAULT_COLOR } from "../../../../shared/validate";
import { ServerNav } from "../../../shell/nav";
import {
	actions,
	colsOf,
	onColorInput,
	onLayout,
	state,
	toast,
	toggleFullscreen,
} from "./dashboard_editor_store";
import { GridDashboard } from "./dashboard_grid";
import { saveIndicator } from "./dashboard_save";
import {
	DASHBOARD_LIST_URL,
	dashboardAddUrl,
	dashboardUpdateUrl,
	dashboardViewUrl,
} from "./dashboard_urls";

/** The title bar: the dashboard's name with the back link to the list. */
export function dashboardPageTitle(dash: ServerDashboard | undefined): m.Vnode {
	return (
		<TitleWithBack href={DASHBOARD_LIST_URL} backLabel={t("dash.back")}>
			{dash ? dash.name : t("dash.title")}
		</TitleWithBack>
	);
}

/** The page nav: the colour picker (edit mode) and the Edit/Done toggle. */
export function dashboardNav(dash: ServerDashboard | undefined): m.Children {
	return dash ? (
		<>
			{state.editMode ? (
				<input
					class="dash-color-input"
					type="color"
					value={dash.color ?? DEFAULT_COLOR}
					title={t("dash.color")}
					aria-label={t("dash.color")}
					oninput={(e: Event) => onColorInput(inputValue(e))}
				/>
			) : null}
			<Button
				class="dash-edittoggle secondary"
				aria-pressed={state.editMode}
				label={t(state.editMode ? "dash.done" : "dash.edit")}
				onclick={() => {
					location.href = state.editMode
						? dashboardViewUrl(dash.id)
						: dashboardUpdateUrl(dash.id);
				}}
			/>
		</>
	) : undefined;
}

/** The page header: the save indicator and the fullscreen button. */
export function dashboardHeader(dash: ServerDashboard | undefined): m.Children {
	return dash
		? [
				saveIndicator(state.saveState, true),
				<IconButton
					class="dash-fullscreen"
					label={t(
						document.fullscreenElement
							? "dash.exit_fullscreen"
							: "dash.fullscreen",
					)}
					icon={
						<Icon
							name={
								document.fullscreenElement ? "exit-fullscreen" : "fullscreen"
							}
							class="role-icon"
						/>
					}
					aria-pressed={!!document.fullscreenElement}
					disabled={!document.fullscreenEnabled}
					onclick={() => void toggleFullscreen()}
				/>,
			]
		: null;
}

/** The page body: the add bar (edit mode) over the live grid and the
 * empty-dashboard note below it; a loading note while the dashboard has
 * not loaded yet. */
export function dashboardBody(dash: ServerDashboard | undefined): m.Children {
	if (!dash) return <p class="muted">{t("mgmt.loading")}</p>;
	return [
		<Toast message={toast.message} />,
		state.editMode ? (
			<div class="dash-add-bar">
				<button
					class="dash-add"
					type="button"
					onclick={() => {
						location.href = dashboardAddUrl(dash.id);
					}}
				>
					{`+ ${t("dash.add_widget")}`}
				</button>
			</div>
		) : null,
		<GridDashboard
			widgets={dash.widgets}
			columns={colsOf(dash)}
			editMode={state.editMode}
			actions={actions}
			onLayout={onLayout}
		/>,
		dash.widgets.length ? null : (
			<p class="dash-empty muted">{t("dash.no_widgets")}</p>
		),
	];
}

/** The "not found" page. */
export function dashboardNotFound(): m.Vnode {
	return (
		<Page title={t("dash.title")} nav={<ServerNav active="dashboards" />}>
			<p class="muted">{t("dash.not_found")}</p>
		</Page>
	);
}
