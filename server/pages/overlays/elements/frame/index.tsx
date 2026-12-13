/** @jsx m */
/*
 * Frame widget — a decorative border around whatever it is placed over
 * (typically a camera): a colored edge with an optional corner label. The
 * element is transparent in the middle; the "background" prop only fills the
 * padding ring when set ("" = fully transparent centre).
 */

import { Icon } from "@ui/components/icons";
import type {
	ElementContext,
	ElementProps,
	OverlayElement,
	OverlayElementDef,
} from "@ui/overlay/element";
import { numProp, strProp } from "@ui/overlay/element";
import { bindableForm, colorFields, fontSizeField } from "@ui/overlay/fields";
import type { Vnode } from "mithril";
// biome-ignore lint/correctness/noUnusedImports: used as the JSX factory
import m from "mithril";
import type { OverlayElementSchema } from "../../../../core/overlay_element";

/* ── frame ────────────────────────────────────────────────────────────── */
export interface FrameProps {
	border: string;
	borderWidth: number;
	borderStyle: "solid" | "dashed" | "double";
	cornerRadius: number;
	/** The corner/padding fill; "" = fully transparent centre. */
	background: string;
	/** A label pinned in a corner ("" = none). */
	label: string;
	color: string;
	fontSize: number;
	fontFamily: string;
}
export const DEFAULT_FRAME_PROPS: Required<FrameProps> = {
	border: "#f59e0b",
	borderWidth: 8,
	borderStyle: "solid",
	cornerRadius: 0,
	background: "",
	label: "LIVE",
	color: "#ffffff",
	fontSize: 22,
	fontFamily: "Inter, system-ui, sans-serif",
};

function draw(element: OverlayElement, _ctx: ElementContext): Vnode {
	const p = element.props;
	const border = strProp(p, "border", DEFAULT_FRAME_PROPS.border);
	const borderWidth = numProp(
		p,
		"borderWidth",
		DEFAULT_FRAME_PROPS.borderWidth,
	);
	const borderStyle = strProp(
		p,
		"borderStyle",
		DEFAULT_FRAME_PROPS.borderStyle,
	);
	const cornerRadius = numProp(
		p,
		"cornerRadius",
		DEFAULT_FRAME_PROPS.cornerRadius,
	);
	const background = strProp(p, "background", DEFAULT_FRAME_PROPS.background);
	const label = strProp(p, "label", DEFAULT_FRAME_PROPS.label);
	const color = strProp(p, "color", DEFAULT_FRAME_PROPS.color);
	const fontSize = numProp(p, "fontSize", DEFAULT_FRAME_PROPS.fontSize);
	const fontFamily = strProp(p, "fontFamily", DEFAULT_FRAME_PROPS.fontFamily);

	return (
		<div
			style={{
				width: "100%",
				height: "100%",
				boxSizing: "border-box",
				position: "relative",
				border: `${borderWidth}px ${borderStyle} ${border}`,
				borderRadius: `${cornerRadius}px`,
				background: background || "transparent",
				padding: Math.max(
					0,
					Math.round(Math.min(borderWidth * 2.5, 40)) - borderWidth,
				),
			}}
		>
			{label ? (
				<div
					style={{
						position: "absolute",
						top: `${-Math.round(fontSize * 0.55)}px`,
						left: "16px",
						padding: `${Math.round(fontSize * 0.15)}px ${Math.round(fontSize * 0.5)}px`,
						background: border,
						borderRadius: `${Math.max(2, Math.round(cornerRadius * 0.4))}px`,
						color,
						fontFamily,
						fontSize: `${fontSize}px`,
						fontWeight: "700",
						letterSpacing: "0.1em",
					}}
				>
					{label}
				</div>
			) : null}
		</div>
	);
}

function editForm({
	element: e,
	mutate,
	variables,
	variableUrl,
}: ElementProps): Vnode {
	return bindableForm({
		element: e,
		mutate,
		variables,
		variableUrl,
		rows: [
			[
				{
					path: "props.border",
					labelKey: "overlay.frame_color",
					type: "color",
					value: strProp(e.props, "border", DEFAULT_FRAME_PROPS.border),
				},
				{
					path: "props.borderWidth",
					labelKey: "overlay.frame_width",
					type: "number",
					min: 0,
					max: 80,
					value: numProp(
						e.props,
						"borderWidth",
						DEFAULT_FRAME_PROPS.borderWidth,
					),
				},
			],
			[
				{
					path: "props.borderStyle",
					labelKey: "overlay.frame_style",
					type: "select",
					value: strProp(
						e.props,
						"borderStyle",
						DEFAULT_FRAME_PROPS.borderStyle,
					),
					options: [
						{ value: "solid", label: "solid" },
						{ value: "dashed", label: "dashed" },
						{ value: "double", label: "double" },
					],
				},
				{
					path: "props.cornerRadius",
					labelKey: "overlay.frame_radius",
					type: "number",
					min: 0,
					max: 200,
					value: numProp(
						e.props,
						"cornerRadius",
						DEFAULT_FRAME_PROPS.cornerRadius,
					),
				},
			],
			[
				{
					path: "props.label",
					labelKey: "overlay.frame_label",
					type: "text",
					value: strProp(e.props, "label", DEFAULT_FRAME_PROPS.label),
				},
			],
			[
				...colorFields(e.props, [
					{
						key: "color",
						labelKey: "overlay.frame_label_color",
						fallback: "#ffffff",
					},
				]),
				fontSizeField(e.props, 22, {
					labelKey: "overlay.frame_label_size",
				}),
			],
		],
	});
}

export const frameElement: OverlayElementDef & OverlayElementSchema = {
	type: "frame",
	category: "widgets",

	labelKey: "overlay.add_frame",
	icon: () => <Icon name="frame" class="role-icon" />,
	order: 94,
	defaultProps: { ...DEFAULT_FRAME_PROPS },
	propKeys: [
		"border",
		"borderWidth",
		"borderStyle",
		"cornerRadius",
		"background",
		"label",
		"color",
		"fontSize",
	],
	defaultSize: { width: 640, height: 360 },
	draw,
	editForm,
	handles: "box",
	normalizeProps(_p, read) {
		const d = DEFAULT_FRAME_PROPS;
		return {
			border: read.hex("border", d.border),
			borderWidth: read.num("borderWidth", d.borderWidth, 0, 200),
			borderStyle: read.oneOf(
				"borderStyle",
				["solid", "dashed", "double"],
				d.borderStyle,
			),
			cornerRadius: read.num("cornerRadius", d.cornerRadius, 0, 1000),
			// background is "" (transparent) by design, not a stored hex —
			// normalize it as a string.
			background:
				typeof _p.background === "string" && _p.background !== ""
					? read.hex("background", _p.background)
					: "",
			label: read.str("label", d.label, 24),
			color: read.hex("color", d.color),
			fontSize: read.num("fontSize", d.fontSize, 6, 400),
			fontFamily: read.str("fontFamily", d.fontFamily, 300),
		};
	},
};
