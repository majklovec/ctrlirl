/* Dedicated "add widget" page: /dashboards/add/<id>/. The dashboard's
 * "Add widget" button links here; picking a type (per device group or an
 * independent kick widget) and an optional name replaces the old in-page
 * dropdown. The device is carried by the option itself (its group), and
 * type-specific config is set in this form and can be edited later from the
 * widget's config button. The widget lands on the next
 * free grid slot and the page returns to the (live) dashboard view. A 409
 * conflict reloads the server copy; the widget is not added twice. */

import { ApiError, apiJson, apiTry } from "@ui/api_client";
import { Button, Field, Input, Page } from "@ui/components/";
import { inputValue } from "@ui/dom";
import { t } from "@ui/i18n";
import { mountPage, setHeaderColor, uuid } from "@ui/util";
import m from "mithril";
import type {
	ServerDashboard,
	ServerDashboardWidget,
	WidgetType,
} from "../../../../shared/contracts/wire";
import {
	configFieldName,
	visibleWidgetConfigFields,
} from "../../../../shared/contracts/wire";
import { DEFAULT_COLOR } from "../../../../shared/validate";
import { ServerNav } from "../../../shell/nav";
import { isIndependent } from "./dashboard_connections";
import { devices, refreshDevices } from "./dashboard_devices";
import { dashboardViewUrl } from "./dashboard_urls";
import {
	independentTypes,
	typeLabel,
	widgetSize,
	widgetTypesFor,
} from "./dashboard_widgets";
import { configSelectField } from "./widget_config_select";
import { widgetModule } from "./widget_registry";

const ADD_PATH_RE = /\/dashboards\/add\/([^/]+)\/?$/;

type SaveState = "idle" | "saving" | "saved" | "error";

const state = {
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
function typeGroups(): {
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

const optionValue = (device: string, type: WidgetType): string =>
	device ? `${device}|${type}` : type;

/** The select value for the current choice ("" while nothing is picked). */
function selectedValue(): string {
	if (!state.type) return "";
	if (!isIndependent(state.type))
		return devices.list?.some((d) => d.id === state.device)
			? optionValue(state.device, state.type)
			: "";
	return state.type;
}

function onTypeChange(value: string): void {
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

async function submit(): Promise<void> {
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

// ---------------------------------------------------------------------- view

const App: m.Component = {
	view() {
		const dash = state.dash;
		if (state.notFound) {
			return (
				<Page title={t("dash.title")} nav={<ServerNav active="dashboards" />}>
					<p class="muted">{t("dash.not_found")}</p>
				</Page>
			);
		}
		if (!dash)
			return (
				<Page title={t("dash.title")} nav={<ServerNav active="dashboards" />}>
					<p class="muted">{t("mgmt.loading")}</p>
				</Page>
			);

		const type = state.type;
		const groups = typeGroups();
		return (
			<Page
				title={t("dash.title")}
				headerRight={[
					<a class="dash-back" href="/dashboards/">
						{t("dash.back")}
					</a>,
				]}
			>
				<div class="dash-add-page">
					{[
						<h2 class="dash-add-heading">{t("dash.add_widget")}</h2>,
						<form
							class="dash-add-form"
							onsubmit={(e: Event) => {
								e.preventDefault();
								void submit();
							}}
						>
							{[
								<Field
									key="type"
									label={t("dash.widget_type")}
									control={
										<select
											value={selectedValue()}
											onchange={(e: Event) => onTypeChange(inputValue(e))}
										>
											{[
												<option key="choose" value="">
													{t("dash.widget_choose")}
												</option>,
												...groups.map((g) => (
													<optgroup key={g.label} label={g.label}>
														{g.types.map((ty) => (
															<option
																key={optionValue(g.device, ty)}
																value={optionValue(g.device, ty)}
															>
																{typeLabel(ty)}
															</option>
														))}
													</optgroup>
												)),
											]}
										</select>
									}
								/>,
								...(type
									? visibleWidgetConfigFields(
											widgetModule(type)?.configFields ?? [],
										).map((f) => {
											const name = configFieldName(f);
											return typeof f !== "string" && f.type === "select" ? (
												<Field
													key={name}
													label={t(`dash.widget_${name}`)}
													control={
														<select
															value={
																configSelectField(
																	f,
																	widgetModule(type),
																	state.config[name] ?? "",
																).value
															}
															onchange={(e: Event) => {
																state.config[name] = (
																	e.target as HTMLSelectElement
																).value;
															}}
														>
															{
																configSelectField(
																	f,
																	widgetModule(type),
																	state.config[name] ?? "",
																).options
															}
														</select>
													}
												/>
											) : (
												<Field
													key={name}
													label={t(`dash.widget_${name}`)}
													control={
														<Input
															target={state.config}
															prop={name}
															type="text"
															placeholder={t(`dash.widget_${name}`)}
														/>
													}
												/>
											);
										})
									: []),
								<div key="actions" class="dash-config-actions dash-add-actions">
									{[
										<Button
											label={t("dash.add")}
											type="submit"
											disabled={!state.type || state.saveState === "saving"}
										/>,
										state.saveState === "saving" ? (
											<span class="dash-save dash-save-saving">
												{t("dash.saving")}
											</span>
										) : null,
										state.saveState === "error" ? (
											<span class="dash-save dash-save-error">
												{t("dash.save_error")}
											</span>
										) : null,
									]}
								</div>,
							]}
						</form>,
					]}
				</div>
			</Page>
		);
	},
};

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
	void mountPage(() => t("dash.title"), App);
	await refreshDevices();
	m.redraw();
})();
