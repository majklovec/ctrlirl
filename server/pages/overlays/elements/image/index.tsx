/** @jsx m */

import { Icon } from "@ui/components/icons";
import { libraryAssetField } from "@ui/overlay/asset_picker";
import type {
	ElementContext,
	ElementProps,
	OverlayElement,
	OverlayElementDef,
} from "@ui/overlay/element";
import type { Vnode } from "mithril";
import m from "mithril";
import type { OverlayElementSchema } from "../../../../core/overlay_element";
import {
	libraryAssetUrl,
	missingAssetPlaceholder,
} from "../../lib/asset_media";

export interface ImageProps {
	/** id of a file in the user's asset library; `""` (or a missing file)
	 * renders an empty box */
	libraryAssetId: string;
}

export const DEFAULT_IMAGE_PROPS: Required<ImageProps> = {
	libraryAssetId: "",
};

function draw(element: OverlayElement, ctx: ElementContext): Vnode {
	const url = libraryAssetUrl(element, ctx);
	if (!url) return missingAssetPlaceholder("overlay.missing_image");
	return m("img.overlay-image", {
		src: url,
		alt: element.name,
		draggable: false,
	});
}

function editForm({ element: e, mutate }: ElementProps): Vnode {
	return <>{libraryAssetField(e, mutate, "image")}</>;
}

function validate(e: OverlayElement): string[] {
	const problems: string[] = [];
	if (e.props.libraryAssetId === undefined)
		problems.push("image has no asset selected");
	return problems;
}

export const imageElement: OverlayElementDef & OverlayElementSchema = {
	type: "image",
	category: "media",

	labelKey: "overlay.add_image",
	icon: () => <Icon name="image" class="role-icon" />,
	order: 60,
	defaultProps: { libraryAssetId: "" },
	propKeys: ["libraryAssetId"],
	defaultSize: { width: 240, height: 160 },
	draw,
	editForm,
	validate,
	handles: "box",
	serverAssetProps: ["libraryAssetId"],
	normalizeProps(_props, read) {
		return {
			libraryAssetId: read.str("libraryAssetId", "", 200),
		};
	},
};
