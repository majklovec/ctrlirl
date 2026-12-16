import m from "mithril";
import moduleIcons from "../../generated/module_icons";

const icons = new Map(Object.entries(moduleIcons));

/** The module's pictogram (client/modules/<id>/icon.svg, emitted to
 * generated/module_icons.ts) as an <img> sized to 1em; id-keyed from the
 * generated map, so the kit never names a module. */
export function moduleIcon(id: string): m.Vnode | null {
	const src = icons.get(id);
	return src ? m("img", { class: "module-icon", src, alt: "" }) : null;
}