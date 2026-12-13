/* The state + behaviour of the dashboard grid page (view/edit), split out
 * of dashboard_editor.tsx: the loaded dashboard, the debounced autosave
 * with optimistic concurrency, the widget grid actions and the rebase onto
 * a `dashboards.changed` broadcast. The page assembles the view
 * (dashboard_editor_view.tsx) around it; the page's toast slot lives here
 * so the store can surface conflicts and fullscreen failures. */
import { ApiError, apiJson, apiTry } from "@ui/api_client";
import { useToast } from "@ui/components/";
import { t } from "@ui/i18n";
import { setHeaderColor } from "@ui/util";
import m from "mithril";
import type {
	ServerDashboard,
	ServerDashboardWidget,
} from "../../../../shared/contracts/wire";
import { syncConnectionsFor } from "./dashboard_connections";
import { type SaveState } from "./dashboard_save";
import { type WidgetActions } from "./dashboard_widgets";

const SAVE_DEBOUNCE_MS = 500;

export const state = {
	dash: undefined as ServerDashboard | undefined,
	notFound: false,
	editMode: false,
	saveState: "idle" as SaveState,
	saving: false,
};

let saveTimer: number | null = null;
let savedTimer: number | null = null;
/** The page's toast slot (rendered by the page; used for conflicts and
 * fullscreen failures). */
export const toast = useToast();

// -------------------------------------------------------------------- helpers

export function colsOf(dash: ServerDashboard | undefined): number {
	return dash?.columns ?? 12;
}

export async function toggleFullscreen(): Promise<void> {
	try {
		if (document.fullscreenElement) await document.exitFullscreen();
		else {
			const main = document.querySelector("main");
			if (!main) throw new Error("Main element not found");
			await main.requestFullscreen();
		}
	} catch (err) {
		toast.show(
			t("dash.fullscreen_error", {
				error: err instanceof Error ? err.message : String(err),
			}),
		);
	}
}

// ---------------------------------------------------------------------- save

export function scheduleSave(): void {
	state.saveState = "saving";
	if (saveTimer !== null) window.clearTimeout(saveTimer);
	saveTimer = window.setTimeout(() => void doSave(), SAVE_DEBOUNCE_MS);
	m.redraw();
}

async function doSave(): Promise<void> {
	const dash = state.dash;
	if (!dash || state.saving) return;
	if (saveTimer !== null) {
		window.clearTimeout(saveTimer);
		saveTimer = null;
	}
	state.saving = true;
	state.saveState = "saving";
	m.redraw();
	try {
		const body = await apiJson<{ dashboard?: ServerDashboard }>(
			`/api/dashboards/${encodeURIComponent(dash.id)}`,
			{
				method: "PUT",
				body: {
					name: dash.name,
					color: dash.color,
					widgets: dash.widgets,
					version: dash.version,
				},
			},
		);
		const fresh = body.dashboard;
		if (fresh) {
			// Adopt the bumped version so the next save targets the latest revision;
			// keep our local widget objects (live bodies reference them).
			dash.version = fresh.version;
			dash.name = fresh.name;
			dash.color = fresh.color;
			dash.columns = fresh.columns;
		}
		state.saveState = "saved";
		if (savedTimer !== null) window.clearTimeout(savedTimer);
		savedTimer = window.setTimeout(() => (state.saveState = "idle"), 2_000);
	} catch (err) {
		if (err instanceof ApiError && err.status === 409) {
			// another client saved first: rebase onto its copy
			const conflict = err.body as { current?: ServerDashboard } | null;
			await resync(conflict?.current);
			toast.show(t("dash.conflict"), true);
			return;
		}
		state.saveState = "error";
		// Show the server's reason (e.g. a widget bound to a removed device);
		// validation failures come back as `ok: false` with that reason.
		const detail =
			err instanceof Error && err.message ? ` (${err.message})` : "";
		toast.show(t("dash.save_error") + detail);
	} finally {
		state.saving = false;
		m.redraw();
	}
}

/** Rebase the dashboard onto the server copy (a saved `prefer` or a fresh GET). */
async function resync(prefer?: ServerDashboard): Promise<void> {
	const id = state.dash?.id;
	if (!id) return;
	let fresh = prefer;
	if (!fresh)
		fresh = (
			await apiTry<{ dashboard?: ServerDashboard }>(
				`/api/dashboards/${encodeURIComponent(id)}`,
			)
		)?.dashboard;
	if (fresh) {
		state.dash = {
			...state.dash!,
			widgets: fresh.widgets,
			version: fresh.version,
			name: fresh.name,
			color: fresh.color,
			columns: fresh.columns,
		};
		syncConnectionsFor(state.dash);
	}
	state.saveState = "idle";
	m.redraw();
}

// -------------------------------------------------------------- widget edits

export function onLayout(widgets: ServerDashboardWidget[]): void {
	if (!state.dash) return;
	state.dash = { ...state.dash!, widgets };
	scheduleSave();
}

export function removeWidget(widget: ServerDashboardWidget): void {
	const dash = state.dash;
	if (!dash) return;
	state.dash = {
		...dash,
		widgets: dash.widgets.filter((w) => w.id !== widget.id),
	};
	syncConnectionsFor(state.dash);
	scheduleSave();
}

export function hideWidget(widget: ServerDashboardWidget): void {
	const dash = state.dash;
	if (!dash) return;
	state.dash = {
		...dash,
		widgets: dash.widgets.map((w) =>
			w.id === widget.id ? { ...w, visible: !w.visible } : w,
		),
	};
	scheduleSave();
}

export const actions: WidgetActions = {
	remove: removeWidget,
	hide: hideWidget,
};

// ------------------------------------------------------------- dashboard ops

export function onColorInput(value: string): void {
	const dash = state.dash;
	if (!dash) return;
	dash.color = value;
	setHeaderColor(value);
	scheduleSave();
}

export function onDashboardsChanged(
	data: {
		id: string;
		color?: string;
		widgets: ServerDashboardWidget[];
		version: number;
	} | null,
): void {
	// Saved from another client/window: rebase onto the server copy silently.
	if (!data || data.id !== state.dash?.id) return;
	void resync({
		...state.dash!,
		color: data.color,
		widgets: data.widgets,
		version: data.version,
	});
}
