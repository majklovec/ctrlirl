import type { ElementProps, OverlayElement } from "@ui/overlay/element";
import { numProp, strProp } from "@ui/overlay/element";
import { bindableForm, type FormField } from "@ui/overlay/fields";
import type { Vnode } from "mithril";
import type { PropReaders } from "../../../../../core/overlay_element";

export interface ShapeDefaults {
	fill: string;
	stroke: string;
	strokeWidth: number;
}

export function shapeStyle(
	element: OverlayElement,
	defaults: ShapeDefaults,
	borderRadius: string,
): { background: string; border: string | undefined; borderRadius: string } {
	const { fill, stroke, strokeWidth } = defaults;
	const props = element.props;
	const resolvedFill = strProp(props, "fill", fill);
	const resolvedStroke = strProp(props, "stroke", stroke);
	const resolvedWidth = numProp(props, "strokeWidth", strokeWidth);
	return {
		background: resolvedFill,
		border:
			resolvedWidth > 0
				? `${resolvedWidth}px solid ${resolvedStroke}`
				: undefined,
		borderRadius,
	};
}

export function shapeEditForm(
	attrs: ElementProps,
	defaults: ShapeDefaults,
	radius?: number,
): Vnode {
	const { element, mutate, variables, variableUrl } = attrs;
	const rows: FormField[][] = [
		[
			{
				path: "props.fill",
				labelKey: "overlay.fill",
				type: "color",
				value: strProp(element.props, "fill", defaults.fill),
			},
			{
				path: "props.stroke",
				labelKey: "overlay.stroke",
				type: "color",
				value: strProp(element.props, "stroke", defaults.stroke),
			},
		],
		[
			{
				path: "props.strokeWidth",
				labelKey: "overlay.stroke_width",
				type: "number",
				value: numProp(element.props, "strokeWidth", defaults.strokeWidth),
			},
		],
	];
	if (radius !== undefined) {
		rows[1].push({
			path: "props.radius",
			labelKey: "overlay.radius",
			type: "number",
			min: 0,
			value: radius,
		});
	}
	return bindableForm({
		element,
		mutate,
		variables,
		variableUrl,
		rows,
	});
}

export function validateStrokeWidth(element: OverlayElement): string[] {
	const width = numProp(element.props, "strokeWidth", 0);
	return width < 0 || width > 500 ? ["stroke width out of range (0–500)"] : [];
}

export function normalizeShapeProps(
	read: PropReaders,
	defaults: ShapeDefaults,
): ShapeDefaults {
	return {
		fill: read.hex("fill", defaults.fill),
		stroke: read.hex("stroke", defaults.stroke),
		strokeWidth: read.num("strokeWidth", defaults.strokeWidth, 0, 500),
	};
}
