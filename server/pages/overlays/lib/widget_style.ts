/*
 * The style block the card-style widgets share (counter, credits, featured,
 * lower third, socials, tasks): text colour, accent, card background, corner
 * radius, font size and font family. The element's DEFAULT_*_PROPS supplies
 * every fallback in one place; the normaliser keeps the per-element
 * `normalizeProps` off its copy of the six identical reader lines. The form
 * fields stay where they are (`colorFields`/`fontSizeField` in
 * @ui/overlay/fields) — their composition is deliberately element-specific.
 */
import { numProp, strProp } from "@ui/overlay/element";
import type { PropReaders } from "../../../core/overlay_element";

/** The style keys a card-style widget can carry in its DEFAULT_*_PROPS
 * (credits has no radius, hence the option). */
export interface WidgetStyleDefaults {
	color: string;
	accent: string;
	background: string;
	radius?: number;
	fontSize: number;
	fontFamily: string;
}

/** The normalised shared style keys: hex colours, ranged numbers, the font
 * family clipped to 300 chars. `keys` limits the output to the keys an
 * element actually has (e.g. credits stores no radius). */
export const normalizeWidgetStyle = (
	read: PropReaders,
	d: WidgetStyleDefaults,
	keys?: readonly (keyof WidgetStyleDefaults)[],
): Record<string, unknown> => {
	const style: Record<string, unknown> = {
		color: read.hex("color", d.color),
		accent: read.hex("accent", d.accent),
		background: read.hex("background", d.background),
		radius: read.num("radius", d.radius ?? 0, 0, 500),
		fontSize: read.num("fontSize", d.fontSize, 6, 400),
		fontFamily: read.str("fontFamily", d.fontFamily, 300),
	};
	if (!keys) return style;
	const out: Record<string, unknown> = {};
	for (const k of keys) out[k] = style[k];
	return out;
};

/** The same style keys read from raw props, with the coercions the
 * per-element `strProp`/`numProp` draw-time lines used. */
export const cardStyle = (
	p: Record<string, unknown>,
	d: WidgetStyleDefaults,
): WidgetStyleDefaults => {
	const style: WidgetStyleDefaults = {
		color: strProp(p, "color", d.color),
		accent: strProp(p, "accent", d.accent),
		background: strProp(p, "background", d.background),
		fontSize: numProp(p, "fontSize", d.fontSize),
		fontFamily: strProp(p, "fontFamily", d.fontFamily),
	};
	// Only carried when the element's defaults define it (all but credits).
	if (d.radius !== undefined) style.radius = numProp(p, "radius", d.radius);
	return style;
};
