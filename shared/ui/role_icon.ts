import m from "mithril";
import roleIcons from "../../generated/role_icons";
import type { Role } from "../contracts/roles";

const icons = new Map(Object.entries(roleIcons));

export function roleIcon(role: Role): m.Vnode | undefined {
    const src = icons.get(role);
    return src
        ? m("img", { class: `role-icon role-icon-${role}`, src, alt: "" })
        : undefined;
}
