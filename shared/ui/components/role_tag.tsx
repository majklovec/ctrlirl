/** @jsx m */
/* Generic role marker with the translated role as tooltip; the pictogram is
 * owned by the role itself (client/roles/<id>/icon.svg). */
// biome-ignore lint/correctness/noUnusedImports: used as the JSX factory
import m from "mithril";
import type { Role } from "@shared/contracts/roles";
import { t } from "@shared/ui/i18n";
import type { MithrilJSXComponent } from "../jsx";
import { roleIcon } from "@shared/ui/role_icon";

export const RoleTag = {
	view: ({ attrs: { role } }) => (
		<span class={`role role-${role}`} title={t(`role.${role}`)}>
			{roleIcon(role) ?? null}
		</span>
	),
} as MithrilJSXComponent<{ role: Role }>;
