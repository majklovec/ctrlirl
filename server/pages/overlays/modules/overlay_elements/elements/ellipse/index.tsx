/** @jsx m */

import { Icon } from "@ui/components/icons";
import type {
	ElementContext,
	ElementProps,
	OverlayElement,
	OverlayElementDef,
} from "@ui/overlay/element";
import type { Vnode } from "mithril";
import m from "mithril";
import type { OverlayElementSchema } from "../../../../../../core/overlay_element";
import {
	normalizeShapeProps,
	shapeEditForm,
	shapeStyle,
	validateStrokeWidth,
} from "../../lib/shape_utils";

export interface EllipseProps {
	fill: string;
	stroke: string;
	strokeWidth: number;
}

export const DEFAULT_ELLIPSE_PROPS: Required<EllipseProps> = {
	fill: "#3b82f6",
	stroke: "#000000",
	strokeWidth: 0,
};

function draw(element: OverlayElement, _ctx: ElementContext): Vnode {
	return m(".overlay-shape", {
		style: shapeStyle(element, DEFAULT_ELLIPSE_PROPS, "50%"),
	});
}

function editForm(props: ElementProps): Vnode {
	return shapeEditForm(props, DEFAULT_ELLIPSE_PROPS);
}

function validate(e: OverlayElement): string[] {
	return validateStrokeWidth(e);
}

export const ellipseElement: OverlayElementDef & OverlayElementSchema = {
	type: "ellipse",
	category: "basics",

	labelKey: "overlay.add_ellipse",
	icon: () => <Icon name="ellipse" class="role-icon" />,
	order: 30,
	defaultProps: { ...DEFAULT_ELLIPSE_PROPS },
	propKeys: ["fill", "stroke", "strokeWidth"],
	defaultSize: { width: 240, height: 160 },
	draw,
	editForm,
	validate,
	handles: "box",
	normalizeProps(_props, read) {
		return { ...normalizeShapeProps(read, DEFAULT_ELLIPSE_PROPS) };
	},
};
