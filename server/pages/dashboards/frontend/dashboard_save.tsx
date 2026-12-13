/** @jsx m */
/*
 * The save-state indicator shared by the dashboard pages: the small pill by
 * the view/edit page's fullscreen button and next to the add page's Add
 * button. The idle state renders an empty span (no visible pill).
 */
import { t } from "@ui/i18n";
import m from "mithril";

export type SaveState = "idle" | "saving" | "saved" | "error";

/** The indicator's text for a state (`""` while idle). */
function saveStateLabel(state: SaveState): string {
	switch (state) {
		case "saving":
			return t("dash.saving");
		case "saved":
			return t("dash.saved");
		case "error":
			return t("dash.save_error");
		default:
			return "";
	}
}

/** The indicator pill. `keepIdle` keeps the (empty) pill mounted in the
 * layout when idle — the view/edit page's header does that, so the button
 * next to it does not shift when the state flips; the add page drops it. */
export function saveIndicator(
	state: SaveState,
	keepIdle = false,
): m.Vnode | null {
	if (state === "idle" && !keepIdle) return null;
	return (
		<span class={["dash-save", `dash-save-${state}`].filter(Boolean).join(" ")}>
			{saveStateLabel(state)}
		</span>
	);
}
