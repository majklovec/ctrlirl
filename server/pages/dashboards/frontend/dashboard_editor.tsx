/* The dashboard grid page, shared by the two entity pages:
 *   dashboard_view.tsx    /dashboards/view/<id>/  read-only
 *   dashboard_update.tsx  /dashboards/edit/<id>/  editing
 * One GridStack grid renders the live widgets; the update page makes the
 * dashboard colour editable and lets widgets be dragged/resized,
 * hidden, removed, renamed and re-configured; the dashboard name is renamed
 * from the list page; new widgets are added on the
 * dedicated page `/dashboards/add/<id>/` (dashboard_add.tsx). "Edit" / "Done"
 * navigate between the two URLs. Layout + name changes autosave (debounced)
 * with optimistic concurrency: a 409 reloads the server copy and toasts the
 * conflict. Broadcast `dashboards.changed` events rebase the dashboard from
 * the server.
 *
 * Split: dashboard_editor_store.ts holds the state and the autosave,
 * dashboard_editor_view.tsx the view parts. */

import { apiTry } from "@ui/api_client";
import { Page } from "@ui/components/";
import { t } from "@ui/i18n";
import { mountPage, setHeaderColor } from "@ui/util";
import m from "mithril";
import type { ServerDashboard } from "../../../../shared/contracts/wire";
import { DEFAULT_COLOR } from "../../../../shared/validate";
import {
	ensureDashboardsWs,
	setDashboardChangedSink,
	syncConnectionsFor,
} from "./dashboard_connections";
import { refreshDevices } from "./dashboard_devices";
import {
	onDashboardsChanged,
	scheduleSave,
	state,
} from "./dashboard_editor_store";
import {
	dashboardBody,
	dashboardHeader,
	dashboardNav,
	dashboardNotFound,
	dashboardPageTitle,
} from "./dashboard_editor_view";
import { setWidgetConfigSaver } from "./dashboard_widgets";

const PATH_RE = /\/dashboards\/(?:view|edit)\/([^/]+)\/?$/;

export type DashboardPageMode = "view" | "update";

const App: m.Component = {
	view() {
		if (state.notFound) return dashboardNotFound();
		const dash = state.dash;
		return (
			<Page
				title={dashboardPageTitle(dash)}
				nav={dashboardNav(dash)}
				headerRight={[dashboardHeader(dash)]}
			>
				{dashboardBody(dash)}
			</Page>
		);
	},
};

// -------------------------------------------------------------------- startup

/** Mount the page in the given mode; the dashboard id comes from the URL. */
export function mountDashboardPage(mode: DashboardPageMode): void {
	state.editMode = mode === "update";
	void (async () => {
		const id = PATH_RE.exec(location.pathname)?.[1] ?? "";
		const body = await apiTry<{ dashboard: ServerDashboard }>(
			`/api/dashboards/${encodeURIComponent(id)}`,
		);
		if (body?.dashboard) {
			state.dash = body.dashboard;
			setHeaderColor(state.dash.color ?? DEFAULT_COLOR);
		} else state.notFound = true;
		setWidgetConfigSaver(() => scheduleSave());
		setDashboardChangedSink(onDashboardsChanged);
		await refreshDevices();
		syncConnectionsFor(state.dash);
		// One-time startup sync: devices.changed then keeps the devices and the
		// widget connections in step, so no polling timer is needed.
		ensureDashboardsWs();
		m.redraw();
	})();
	document.addEventListener("fullscreenchange", () => m.redraw());
	void mountPage(() => t("dash.title"), App);
}
