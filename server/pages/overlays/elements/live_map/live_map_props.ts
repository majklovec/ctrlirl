import {
	cleanBool,
	cleanHex,
	cleanNum,
	cleanStr,
} from "../../lib/schema_utils";

export type LiveMapProvider = "osm" | "arcgis" | "mapy";

/** Single-colour text glyphs — they inherit the marker's `color` prop. */
export const SINGLE_COLOR_ICONS: readonly string[] = [
	"●",
	"▲",
	"■",
	"◆",
	"★",
	"⚑",
	"✚",
	"♥",
	"☀",
	"⚡",
];

/** Full-colour emoji — rendered in their own colours regardless of `color`. */
export const COLOR_ICONS: readonly string[] = ["📍", "🏁", "🏠", "🚗"];

/** Marker glyphs offered in the icon selects (both markers share the set).
 * The flat union is the validation source of truth; the groups support
 * separate single-colour and full-colour options in the selects. */
export const LIVE_MAP_ICONS: readonly string[] = [
	...SINGLE_COLOR_ICONS,
	...COLOR_ICONS,
];

/** Built-in fallback for a marker slot without its own glyph or colour. */
export const DEFAULT_MARKER_ICON = "▶";
export const DEFAULT_MARKER_COLOR = "#d6007f";

export interface LiveMapProps {
	provider: LiveMapProvider;
	zoom: number;
	/** Centre map position as a `"lon,lat"` string, updated by GPS bindings. */
	centerPosition: string;
	mapyKey: string;
	/** UTF-8 glyph of the centre marker (one of `LIVE_MAP_ICONS`). */
	centerIcon: string;
	/** Colour of the centre marker. */
	centerColor: string;
	/** Centre marker glyph size, in pixels. */
	centerSize: number;
	/** Extra marker positions as `"lon,lat"` pairs joined with `";"`. */
	markerPositions: string;
	/** Per-marker glyphs joined with `";"`, aligned with `markerPositions`. */
	markerIcons: string;
	/** Per-marker hex colours joined with `";"`, aligned with `markerPositions`. */
	markerColors: string;
	/** Extra-marker glyph size, in pixels. */
	markerSize: number;
	/** Draw the templated info box below the map. */
	showInfo: boolean;
	/** Info-box `{token}` template. */
	infoTemplate: string;
	/** Info-box font size, in pixels. */
	infoFontSize: number;
	/** Info-box padding, in pixels. */
	infoPadding: number;
	/** Info-box text colour. */
	infoColor: string;
	/** Info-box background colour. */
	infoBackground: string;
	/** Status texts as `idle,live,stale`, comma-separated in that order. */
	status: string;
	/** Seconds the status remains "live" after the centre last moved. */
	liveThreshold: number;
	/** Record the route server-side and draw its live path on the map. */
	keepHistory: boolean;
	/** Colour of the recorded live path. */
	historyColor: string;
}

export const DEFAULT_LIVE_MAP_PROPS: Required<LiveMapProps> = {
	provider: "osm",
	zoom: 15,
	centerPosition: "12.4034,50.1635",
	mapyKey: "",
	centerIcon: "●",
	centerColor: "#3a7afe",
	centerSize: 26,
	markerPositions: "",
	markerIcons: "",
	markerColors: "",
	markerSize: 22,
	showInfo: false,
	infoTemplate: "{distance} · {status}",
	infoFontSize: 14,
	infoPadding: 8,
	infoColor: "#ffffff",
	infoBackground: "#000000",
	status: "🟢,🟠,🟤",
	liveThreshold: 20,
	keepHistory: false,
	historyColor: "#d6007f",
};

/** A marker glyph from `LIVE_MAP_ICONS`; stale values use the fallback. */
export function iconOf(value: unknown, fallback: string): string {
	const icon = cleanStr(value, 8);
	return LIVE_MAP_ICONS.includes(icon) ? icon : fallback;
}

/** The glyph for an extra-marker slot, or its built-in fallback. */
export function markerIconAt(
	icons: string,
	index: number,
	fallback: string,
): string {
	const entry = icons.split(";")[index] ?? "";
	return LIVE_MAP_ICONS.includes(entry) ? entry : fallback;
}

/** The colour for an extra-marker slot, or its built-in fallback. */
export function markerColorAt(
	colors: string,
	index: number,
	fallback: string,
): string {
	return cleanHex(colors.split(";")[index] ?? "", fallback);
}

export function safeProps(rawInput: unknown): LiveMapProps {
	const d = DEFAULT_LIVE_MAP_PROPS;
	const raw: Record<string, unknown> =
		rawInput && typeof rawInput === "object"
			? (rawInput as Record<string, unknown>)
			: {};
	const provider = raw.provider as LiveMapProvider;
	return {
		provider:
			provider === "osm" || provider === "arcgis" || provider === "mapy"
				? provider
				: d.provider,
		zoom: cleanNum(raw.zoom, d.zoom, 0, 25),
		// Keep in-progress strings verbatim; parsing happens at render time.
		// Invalid coordinates preserve the current view during map updates.
		centerPosition: cleanStr(raw.centerPosition, 50) || d.centerPosition,
		mapyKey: cleanStr(raw.mapyKey, 200),
		centerIcon: iconOf(raw.centerIcon, d.centerIcon),
		centerColor: cleanHex(raw.centerColor, d.centerColor),
		centerSize: cleanNum(raw.centerSize, d.centerSize, 8, 96),
		markerPositions: cleanStr(raw.markerPositions, 1000),
		markerIcons: cleanStr(raw.markerIcons, 1000),
		markerColors: cleanStr(raw.markerColors, 1000),
		markerSize: cleanNum(raw.markerSize, d.markerSize, 8, 96),
		showInfo: cleanBool(raw.showInfo),
		infoTemplate: cleanStr(raw.infoTemplate, 400) || d.infoTemplate,
		infoFontSize: cleanNum(raw.infoFontSize, d.infoFontSize, 8, 96),
		infoPadding: cleanNum(raw.infoPadding, d.infoPadding, 0, 48),
		infoColor: cleanHex(raw.infoColor, d.infoColor),
		infoBackground: cleanHex(raw.infoBackground, d.infoBackground),
		status: cleanStr(raw.status, 100),
		liveThreshold: cleanNum(raw.liveThreshold, d.liveThreshold, 0, 3600),
		keepHistory: cleanBool(raw.keepHistory),
		historyColor: cleanHex(raw.historyColor, d.historyColor),
	};
}
