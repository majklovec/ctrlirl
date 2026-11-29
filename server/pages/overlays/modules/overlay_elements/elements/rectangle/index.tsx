/** @jsx m */

import { Icon } from "@ui/components/icons";
import type {
	ElementContext,
	ElementProps,
	OverlayElement,
	OverlayElementDef,
} from "@ui/overlay/element";
import { numProp } from "@ui/overlay/element";
import type { Vnode } from "mithril";
import m from "mithril";
import type { OverlayElementSchema } from "../../../../../../core/overlay_element";
import {
	normalizeShapeProps,
	shapeEditForm,
	shapeStyle,
	validateStrokeWidth,
} from "../../lib/shape_utils";

/** Rectangle / ellipse / line are distinct element types; each carries its
 * own (slimmer) prop set instead of one `shape` discriminator. */
export interface RectangleProps {
	fill: string;
	stroke: string;
	strokeWidth: number;
	/** corner radius in px (0 = square corners) */
	radius: number;
}

export const DEFAULT_RECTANGLE_PROPS: Required<RectangleProps> = {
	fill: "#3b82f6",
	stroke: "#000000",
	strokeWidth: 0,
	radius: 0,
};

function draw(element: OverlayElement, _ctx: ElementContext): Vnode {
	const radius = numProp(
		element.props,
		"radius",
		DEFAULT_RECTANGLE_PROPS.radius,
	);
	return m(".overlay-shape", {
		style: shapeStyle(element, DEFAULT_RECTANGLE_PROPS, `${radius}px`),
	});
}

function editForm(props: ElementProps): Vnode {
	const radius = numProp(
		props.element.props,
		"radius",
		DEFAULT_RECTANGLE_PROPS.radius,
	);
	return shapeEditForm(props, DEFAULT_RECTANGLE_PROPS, radius);
}

function validate(e: OverlayElement): string[] {
	const problems = validateStrokeWidth(e);
	const r = numProp(e.props, "radius", DEFAULT_RECTANGLE_PROPS.radius);
	if (r < 0 || r > 10000) problems.push("radius out of range (0–10000)");
	return problems;
}

export const rectangleElement: OverlayElementDef & OverlayElementSchema = {
	type: "rectangle",
	category: "basics",

	labelKey: "overlay.add_rectangle",
	icon: () => <Icon name="rectangle" class="role-icon" />,
	order: 20,
	defaultProps: { ...DEFAULT_RECTANGLE_PROPS },
	propKeys: ["fill", "stroke", "strokeWidth", "radius"],
	defaultSize: { width: 240, height: 160 },
	draw,
	editForm,
	validate,
	handles: "box",
	normalizeProps(_props, read) {
		const d = DEFAULT_RECTANGLE_PROPS;
		return {
			...normalizeShapeProps(read, d),
			radius: read.num("radius", d.radius, 0, 10000),
		};
	},
};
