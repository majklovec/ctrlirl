/* The state + behaviour of the "add widget" page, split out of
 * dashboard_add.tsx: the picked type (its device group and the config
 * values it collected) and the save that appends the widget on the next
 * free grid slot. The form itself is dashboard_add_form.tsx. */
import { ApiError, apiJson } from "@ui/api_client";
import { t } from "@ui/i18n";
import { uuid } from "@ui/util";
import m from "mithril";
import type {
	ServerDashboard,
	ServerDashboardWidget,
	WidgetType,
} from "../../../../shared/contracts/wire";
import { configFieldName } from "../../../../shared/contracts/wire";
import { isIndependent } from "./dashboard_connections";
import { devices } from "./dashboard_devices";
import { type SaveState } from "./dashboard_save";
import { dashboardViewUrl } from "./dashboard_urls";
import {
	independentTypes,
	typeLabel,
	widgetSize,
	widgetTypesFor,
} from "./dashboard_widgets";
import { widgetModule } from "./widget_registry";

export const state = {
	dash: undefined as ServerDashboard | undefined,
	notFound: false,
	type: "" as WidgetType | "",
	/** The device the picked type's option came from ("" when independent). */
	device: "",
	/** The picked type's config parameter values (module-declared fields). */
	config: {} as Record<string, string>,
	saveState: "idle" as SaveState,
};

// -------------------------------------------------------------------- helpers

/** The next free (x,y) for a widget of the given size, scanning rows then columns. */
function firstFreePosition(
	dash: ServerDashboard,
	size: { w: number; h: number },
): { x: number; y: number } {
	const cols = dash.columns ?? 12;
	let maxY = 0;
	const taken = (x: number, y: number): boolean =>
		dash.widgets.some(
			(w) =>
				w.visible && x >= w.x && x < w.x + w.w && y >= w.y && y < w.y + w.h,
		);
	for (const w of dash.widgets) maxY = Math.max(maxY, w.y + w.h);
	for (let y = 0; y <= maxY; y++) {
		for (let x = 0; x <= cols - size.w; x++) {
			let free = true;
			for (let yy = y; yy < y + size.h && free; yy++)
				for (let xx = x; xx < x + size.w; xx++)
					if (taken(xx, yy)) {
						free = false;
						break;
					}
			if (free) return { x, y };
		}
	}
	return { x: 0, y: maxY };
}

const sortedDevices = () =>
	[...(devices.list ?? [])].sort((a, b) => Number(b.online) - Number(a.online));

/** The widget types offered, grouped per device — the group *is* the device —
 * plus the independent kick types. */
export function typeGroups(): {
	device: string;
	label: string;
	types: WidgetType[];
}[] {
	return [
		...sortedDevices()
			.filter((d) => widgetTypesFor(d).length)
			.map((d) => ({
				device: d.id,
				label: d.hostname || d.id,
				types: widgetTypesFor(d),
			})),
		{
			device: "",
			label: t("dash.grp_independent"),
			types: independentTypes(),
		},
	];
}

/** The picked type's trimmed config parameters (`config` for the widget row) —
 * only types whose module declares fields get one. */
function widgetConfigFor(
	type: WidgetType,
): { config: Record<string, string> } | {} {
	const fields = widgetModule(type)?.configFields ?? [];
	if (fields.length === 0) return {};
	return {
		config: Object.fromEntries(
			fields.map((f) => {
				const name = configFieldName(f);
				let v = (state.config[name] ?? "").trim();
				if (typeof f !== "string" && f.type === "select" && v === "")
					v = f.options[0] ?? "";
				return [name, v];
			}),
		),
	};
}

export const optionValue = (device: string, type: WidgetType): string =>
	device ? `${device}|${type}` : type;

/** The select value for the current choice ("" while nothing is picked). */
export function selectedValue(): string {
	if (!state.type) return "";
	if (!isIndependent(state.type))
		return devices.list?.some((d) => d.id === state.device)
			? optionValue(state.device, state.type)
			: "";
	return state.type;
}

export function onTypeChange(value: string): void {
	const sep = value.lastIndexOf("|");
	if (sep >= 0) {
		const deviceId = value.slice(0, sep);
		const ty = (value.slice(sep + 1) || "") as WidgetType | "";
		// Guard against a device that no longer offers the picked type.
		const d = (devices.list ?? []).find((dd) => dd.id === deviceId);
		if (d && ty !== "" && widgetTypesFor(d).includes(ty)) {
			state.device = deviceId;
			state.type = ty;
			state.config = {};
			m.redraw();
			return;
		}
	}
	state.device = "";
	state.type =
		value === "" || isIndependent(value as WidgetType)
			? (value as WidgetType | "")
			: "";
	state.config = {};
	m.redraw();
}

// ---------------------------------------------------------------------- save

export async function submit(): Promise<void> {
	const dash = state.dash;
	const type = state.type;
	if (!dash || !type || state.saveState === "saving") return;
	if (!isIndependent(type) && !state.device) return;
	const size = widgetSize(type);
	const { x, y } = firstFreePosition(dash, size.default);
	const widget: ServerDashboardWidget = {
		id: uuid(),
		type,
		deviceId: isIndependent(type) ? "" : state.device,
		name: typeLabel(type),
		x,
		y,
		w: size.default.w,
		h: size.default.h,
		visible: true,
		...widgetConfigFor(type),
	};
	state.saveState = "saving";
	m.redraw();
	try {
		await apiJson(`/api/dashboards/${encodeURIComponent(dash.id)}`, {
			method: "PUT",
			body: {
				name: dash.name,
				color: dash.color,
				widgets: [...dash.widgets, widget],
				version: dash.version,
			},
		});
		state.saveState = "saved";
		m.redraw();
		location.href = dashboardViewUrl(dash.id);
	} catch (err) {
		// a 409 carries the other client's copy: rebase; the widget was not added
		if (err instanceof ApiError && err.status === 409) {
			const conflict = err.body as { current?: ServerDashboard } | null;
			if (conflict?.current) state.dash = conflict.current;
		}
		state.saveState = "error";
		m.redraw();
	}
}
