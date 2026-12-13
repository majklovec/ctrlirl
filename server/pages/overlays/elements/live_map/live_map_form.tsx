/** @jsx m */
import type { ControlOption } from "@ui/components/dynamic_form";
import { Icon } from "@ui/components/icons";
import { t } from "@ui/i18n";
import type { ElementProps, OverlayElement } from "@ui/overlay/element";
import { bindableForm, bindField, type FormRow } from "@ui/overlay/fields";
import { parsePosition } from "@ui/overlay/geo";
import type { Vnode } from "mithril";
import m from "mithril";
import {
	COLOR_ICONS,
	DEFAULT_MARKER_COLOR,
	type LiveMapProps,
	SINGLE_COLOR_ICONS,
	safeProps,
} from "./live_map_props";

/* ── Edit form ────────────────────────────────────────────────────── */

/** The icon `<select>` groups shared by the centre-marker and per-marker
 * glyph pickers (emoji first, then single-colour glyphs). */
function iconOptionGroups(): ControlOption[] {
	return [
		{
			label: t("overlay.live_map_icon_group_color"),
			options: COLOR_ICONS.map((g) => ({ value: g, label: g })),
		},
		{
			label: t("overlay.live_map_icon_group_single"),
			options: SINGLE_COLOR_ICONS.map((g) => ({ value: g, label: g })),
		},
	];
}

interface MarkerSlotsAttrs {
	p: LiveMapProps;
	mutate: ElementProps["mutate"];
}

/** Per-marker icon + colour rows, derived from the `";"`-separated slots of
 * `markerPositions`. Each row owns its icon/colour (`markerIcons`/
 * `markerColors`, index-aligned); an empty slot uses the built-in default
 * glyph/colour. Position input itself lives in the bindable field above. */
const MarkerSlots: m.Component<MarkerSlotsAttrs> = {
	view: (v: Vnode<MarkerSlotsAttrs>): Vnode => {
		const { p, mutate } = v.attrs;
		const posSlots = p.markerPositions ? p.markerPositions.split(";") : [];
		const iconSlots = p.markerIcons.split(";");
		const colorSlots = p.markerColors.split(";");
		const groups = iconOptionGroups();

		const writeIconSlot = (i: number, value: string) =>
			mutate((el) => {
				const icons = String(el.props.markerIcons).split(";");
				while (icons.length <= i) icons.push("");
				icons[i] = value;
				el.props.markerIcons = icons.join(";");
			});
		const writeColorSlot = (i: number, value: string) =>
			mutate((el) => {
				const colors = String(el.props.markerColors).split(";");
				while (colors.length <= i) colors.push("");
				colors[i] = value;
				el.props.markerColors = colors.join(";");
			});

		return (
			<div class="ov-field">
				<span class="ov-lbl">{t("overlay.live_map_marker_list")}</span>
				<div>
					{posSlots.map((_, i) => (
						<div class="ov-grid3" key={i}>
							<select
								class="ov-marker-icon"
								value={iconSlots[i] ?? ""}
								onchange={(ev: Event) =>
									writeIconSlot(i, (ev.target as HTMLSelectElement).value)
								}
							>
								<option value="">
									{t("overlay.live_map_marker_icon_default")}
								</option>
								{groups.map((group) =>
									"options" in group ? (
										<optgroup key={group.label} label={group.label}>
											{group.options.map((o) => (
												<option value={o.value} key={o.value}>
													{o.label}
												</option>
											))}
										</optgroup>
									) : (
										<option value={group.value} key={group.value}>
											{group.label}
										</option>
									),
								)}
							</select>
							<input
								type="color"
								class="ov-marker-color"
								value={colorSlots[i] || DEFAULT_MARKER_COLOR}
								oninput={(ev: Event) =>
									writeColorSlot(i, (ev.target as HTMLInputElement).value)
								}
							/>
							<button
								class="ov-bind-chk"
								type="button"
								title={t("overlay.live_map_remove_marker")}
								aria-label={t("overlay.live_map_remove_marker")}
								onclick={() =>
									mutate((el) => {
										const slots = String(el.props.markerPositions).split(";");
										slots.splice(i, 1);
										el.props.markerPositions = slots.join(";");
										const icons = String(el.props.markerIcons).split(";");
										icons.splice(i, 1);
										el.props.markerIcons = icons.join(";");
										const colors = String(el.props.markerColors).split(";");
										colors.splice(i, 1);
										el.props.markerColors = colors.join(";");
									})
								}
							>
								<Icon name="close" class="role-icon" />
							</button>
						</div>
					))}
					<div class="ov-field-row">
						<button
							class="ov-add-marker"
							type="button"
							title={t("overlay.live_map_add_marker")}
							onclick={() =>
								mutate((el) => {
									const s = String(el.props.markerPositions);
									el.props.markerPositions = s ? `${s};` : "";
									const icons = String(el.props.markerIcons);
									el.props.markerIcons = icons ? `${icons};` : "";
									const colors = String(el.props.markerColors);
									el.props.markerColors = colors ? `${colors};` : "";
								})
							}
						>
							<Icon name="plus" class="role-icon" />
							<span>{t("overlay.live_map_add_marker")}</span>
						</button>
					</div>
				</div>
			</div>
		);
	},
};

/** Map basics: provider, zoom and the center pin's position/icon/color/size. */
function mapBasicsRows(
	p: LiveMapProps,
	groups: ReturnType<typeof iconOptionGroups>,
): FormRow[] {
	return [
		[
			{
				path: "props.provider",
				labelKey: "overlay.live_map_provider",
				type: "select",
				value: p.provider,
				options: [
					{ value: "osm", label: t("overlay.live_map_provider.osm") },
					{ value: "arcgis", label: t("overlay.live_map_provider.arcgis") },
					{ value: "mapy", label: t("overlay.live_map_provider.mapy") },
				],
			},
			{
				path: "props.zoom",
				labelKey: "overlay.live_map_zoom",
				type: "number",
				value: p.zoom,
				min: 0,
				max: 25,
				step: 1,
			},
		],
		[
			{
				path: "props.centerPosition",
				labelKey: "overlay.live_map_center_position",
				type: "text",
				value: p.centerPosition,
			},
		],
		[
			{
				path: "props.centerIcon",
				labelKey: "overlay.live_map_center_icon",
				type: "select",
				value: p.centerIcon,
				options: groups,
			},
			{
				path: "props.centerColor",
				labelKey: "overlay.live_map_center_color",
				type: "color",
				value: p.centerColor,
			},
			{
				path: "props.centerSize",
				labelKey: "overlay.live_map_center_size",
				type: "number",
				value: p.centerSize,
				min: 8,
				max: 96,
				step: 1,
			},
		],
	];
}

/** The info box rows, only when `showInfo` is on. */
function mapInfoRows(p: LiveMapProps): FormRow[] {
	if (!p.showInfo) return [];
	return [
		[
			{
				path: "props.infoTemplate",
				labelKey: "overlay.live_map_info_template",
				type: "text",
				value: p.infoTemplate,
			},
		],
		[
			{
				path: "props.infoFontSize",
				labelKey: "overlay.live_map_info_font_size",
				type: "number",
				value: p.infoFontSize,
				min: 8,
				max: 96,
				step: 1,
			},
			{
				path: "props.infoPadding",
				labelKey: "overlay.live_map_info_padding",
				type: "number",
				value: p.infoPadding,
				min: 0,
				max: 48,
				step: 1,
			},
		],
		[
			{
				path: "props.infoColor",
				labelKey: "overlay.live_map_info_color",
				type: "color",
				value: p.infoColor,
			},
			{
				path: "props.infoBackground",
				labelKey: "overlay.live_map_info_background",
				type: "color",
				value: p.infoBackground,
			},
		],
	];
}

/** Status text + live threshold, the history toggle and its colour row, and
 * the Mapy.cz key. */
function mapFooterRows(p: LiveMapProps): FormRow[] {
	return [
		[
			{
				path: "props.status",
				labelKey: "overlay.live_map_status",
				type: "text",
				value: p.status,
			},
			{
				path: "props.liveThreshold",
				labelKey: "overlay.live_map_live_threshold",
				type: "number",
				value: p.liveThreshold,
				min: 0,
				max: 3600,
				step: 1,
			},
		],
		[
			{
				path: "props.keepHistory",
				labelKey: "overlay.live_map_keep_history",
				type: "checkbox",
				value: p.keepHistory === true,
			},
		],
		...(p.keepHistory
			? ([
					[
						{
							path: "props.historyColor",
							labelKey: "overlay.live_map_history_color",
							type: "color",
							value: p.historyColor,
						},
					],
				] as FormRow[])
			: ([] as FormRow[])),
		[
			{
				path: "props.mapyKey",
				labelKey: "overlay.live_map_mapy_key",
				type: "text",
				value: p.mapyKey,
			},
		],
	];
}

export function editForm({
	element: e,
	mutate,
	variables,
	variableUrl,
}: ElementProps): Vnode {
	const p = safeProps(e.props);
	const sp = { mutate, variables, variableUrl };
	const groups = iconOptionGroups();

	// `markerPositions` is one bindable string (`lon,lat;lon,lat`) — the
	// marker count (and the rows in `MarkerSlots`) is derived from its `";"`
	// slots.
	const markerPositionsField: Vnode = bindField(
		e,
		"props.markerPositions",
		t("overlay.live_map_marker_positions"),
		<input
			type="text"
			placeholder="lon,lat;lon,lat"
			value={p.markerPositions}
			oninput={(ev: Event) =>
				mutate((el) => {
					el.props.markerPositions = (ev.target as HTMLInputElement).value;
				})
			}
		/>,
		sp,
	);

	return bindableForm({
		element: e,
		mutate,
		variables,
		variableUrl,
		rows: [
			...mapBasicsRows(p, groups),
			markerPositionsField,
			// biome-ignore lint/complexity/noUselessFragments: Adapt the typed component vnode to an untyped form row.
			<>{m(MarkerSlots, { p, mutate })}</>,
			[
				{
					path: "props.markerSize",
					labelKey: "overlay.live_map_marker_size",
					type: "number",
					value: p.markerSize,
					min: 8,
					max: 96,
					step: 1,
				},
			],
			[
				{
					path: "props.showInfo",
					labelKey: "overlay.live_map_show_info",
					type: "checkbox",
					value: p.showInfo === true,
				},
			],
			...mapInfoRows(p),
			...mapFooterRows(p),
		],
	});
}

export function validate(e: OverlayElement): string[] {
	const problems: string[] = [];
	const p = safeProps(e.props);
	if (!parsePosition(p.centerPosition))
		problems.push('centerPosition is not a valid "lon,lat" string');
	for (const [i, entry] of p.markerPositions.split(";").entries()) {
		if (!entry.trim()) continue;
		if (!parsePosition(entry))
			problems.push(`marker ${i + 1} is not a valid "lon,lat" string`);
	}
	return problems;
}
