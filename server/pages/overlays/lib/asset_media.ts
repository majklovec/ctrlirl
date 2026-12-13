/*
 * Shared drawing bits of the media elements (image, video): the asset-library
 * URL resolution and the dashed "no file selected" placeholder box, so each
 * media draw is only its own `<img>`/`<video>` node plus playback wiring.
 */
import { t } from "@ui/i18n";
import type { ElementContext, OverlayElement } from "@ui/overlay/element";
import { strProp } from "@ui/overlay/element";
import type { Vnode } from "mithril";
import m from "mithril";

/** The media element's display URL: the asset-library file the element
 * picks (resolved by the page's context into a browsable URL). */
export const libraryAssetUrl = (
	element: OverlayElement,
	ctx: ElementContext,
): string | undefined => {
	const libraryId = strProp(element.props, "libraryAssetId", "");
	return libraryId ? ctx.assetUrls.get(libraryId) : undefined;
};

/** The dashed empty box drawn while no asset is selected/present; `labelKey`
 * localises its caption (kept per element: "missing image" vs "missing video"). */
export const missingAssetPlaceholder = (labelKey: string): Vnode =>
	m(
		".overlay-shape",
		{
			style: {
				border: "1px dashed rgba(255,255,255,0.4)",
				display: "flex",
				alignItems: "center",
				justifyContent: "center",
				color: "rgba(255,255,255,0.5)",
				fontSize: "14px",
			},
		},
		t(labelKey),
	);
