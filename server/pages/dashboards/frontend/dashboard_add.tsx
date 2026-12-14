/* Dedicated "add widget" page: /dashboards/add/<id>/. The dashboard's
 * "Add widget" button links here; picking a type (per device group or an
 * independent kick widget) and an optional name replaces the old in-page
 * dropdown. The device is carried by the option itself (its group), and
 * type-specific config is set in this form and can be edited later from the
 * widget's config button. The widget lands on the next
 * free grid slot and the page returns to the (live) dashboard view. A 409
 * conflict reloads the server copy; the widget is not added twice.
 *
 * Split: dashboard_add_store.ts holds the state and the save,
 * dashboard_add_form.tsx the form. */

import { apiTry } from "@ui/api_client";
import { Page } from "@ui/components/";
import { t } from "@ui/i18n";
import { mountPage, setHeaderColor } from "@ui/util";
import m from "mithril";
import type { ServerDashboard } from "../../../../shared/contracts/wire";
import { DEFAULT_COLOR } from "../../../../shared/validate";
import { ServerNav } from "../../../shell/nav";
import { dashboardAddForm } from "./dashboard_add_form";
import { state } from "./dashboard_add_store";
import { ensureDashboardsWs } from "./dashboard_connections";
import { refreshDevices } from "./dashboard_devices";

const ADD_PATH_RE = /\/dashboards\/add\/([^/]+)\/?$/;

const App: m.Component = {
	view() {
		if (state.notFound) {
			return (
				<Page title={t("dash.title")} nav={<ServerNav active="dashboards" />}>
					<p class="muted">{t("dash.not_found")}</p>
				</Page>
			);
		}
		if (!state.dash)
			return (
				<Page title={t("dash.title")} nav={<ServerNav active="dashboards" />}>
					<p class="muted">{t("mgmt.loading")}</p>
				</Page>
			);
		return (
			<Page
				title={t("dash.title")}
				headerRight={[
					<a class="dash-back" href="/dashboards/">
						{t("dash.back")}
					</a>,
				]}
			>
				{dashboardAddForm()}
			</Page>
		);
	},
};

// -------------------------------------------------------------------- startup

// -------------------------------------------------------------------- startup

void (async () => {
	const id = ADD_PATH_RE.exec(location.pathname)?.[1] ?? "";
	const body = await apiTry<{ dashboard: ServerDashboard }>(
		`/api/dashboards/${encodeURIComponent(id)}`,
	);
	if (body?.dashboard) {
		state.dash = body.dashboard;
		setHeaderColor(state.dash.color ?? DEFAULT_COLOR);
	} else state.notFound = true;
	// The shared dashboards feed: the form's dynamic config selects (e.g. the
	// preview widget's project-channel picker) are filled from its `project.channels`
	// frames.
	ensureDashboardsWs();
	void mountPage(() => t("dash.title"), App);
	await refreshDevices();
	m.redraw();
})();
