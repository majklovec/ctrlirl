/**
 * The dashboard-side half of the widget declarations: device-bound widgets'
 * sizes and config validation, and the device-offered actions catalogue.
 * The channel-widget hub lives in registry_widget_hub.ts.
 */
import type {
	DashboardAction,
	DashboardActionEntry,
	ModuleWidget,
	WidgetConfigContext,
} from "@shared/contracts/backend_module";
import type { Status, WidgetConfigField } from "@shared/contracts/wire";
import { ALL_MODULES } from "@shared/registry_modules";
import { ROLE_DEFINITIONS } from "@shared/registry_roles";
import { roleServesModule } from "@shared/roles";

/** Dashboard widget types with their default grid size: device widgets
 * (`dashboardWidgets`) plus one per channel-widget hub. */
export const WIDGET_SIZES: ReadonlyMap<string, { w: number; h: number }> =
	new Map(
		ALL_MODULES.flatMap((m) => [
			...(m.dashboardWidgets ?? []).map(
				(w) => [w.type, w.defaultSize] as const,
			),
			...(m.hub ? [[m.hub.widgetType, m.hub.defaultSize] as const] : []),
		]),
	);

/** Device-bound widget declarations by type (the module's server-side contract). */
const DEVICE_WIDGETS: ReadonlyMap<string, ModuleWidget> = new Map(
	ALL_MODULES.flatMap((m) =>
		(m.dashboardWidgets ?? []).map((w) => [w.type, w] as const),
	),
);

/** Config parameter names of a device-bound widget type (none for most). */
export const deviceWidgetConfigFields = (
	type: string,
): readonly WidgetConfigField[] => DEVICE_WIDGETS.get(type)?.configFields ?? [];

/** Whether `type` is a fleet widget (offered once; its config names its devices). */
export const isFleetWidgetType = (type: string): boolean =>
	DEVICE_WIDGETS.get(type)?.fleet === true;

/** Run a device widget's module-declared config validation (throws to reject). */
export function validateDeviceWidgetConfig(
	type: string,
	config: Record<string, string>,
	context: WidgetConfigContext,
): void {
	DEVICE_WIDGETS.get(type)?.validateConfig?.(config, context);
}

// ---------------------------------------------------------------------------
// Dashboard actions (the Buttons widget's catalogue)
// ---------------------------------------------------------------------------

/** `<module>.<action>` — the key a Buttons widget config stores per button. */
export const dashboardActionKey = (moduleId: string, actionId: string) =>
	`${moduleId}.${actionId}`;

/**
 * The operator actions a device offers right now, from the registrations of
 * every module that is enabled in `status.modules` and runs on the device's
 * role (per the role's own module list). The control server merges this into
 * the cached status so the dashboard reads the catalogue off `status.actions`
 * without another RPC.
 */
export function dashboardActionsFor(status: Status): DashboardActionEntry[] {
	const role = status.role;
	const out: DashboardActionEntry[] = [];
	for (const m of ALL_MODULES) {
		if (m.dashboardActions === undefined) continue;
		if (!roleServesModule(ROLE_DEFINITIONS, role, m.id)) continue;
		if (status.modules?.[m.configKey ?? m.id]?.enabled !== true) continue;
		// A factory resolves against the device's live status. The control
		// server calls this on every status push, so dynamic action sets
		// (e.g. one mute button per OBS audio source) track the device itself.
		// The cheap checks above run first so the factory isn't invoked for a
		// module that is disabled or not serving this device's role.
		const decl = m.dashboardActions;
		const actions: readonly DashboardAction[] =
			typeof decl === "function" ? decl(status) : decl;
		if (actions.length === 0) continue;
		const methods = new Set(m.methods ?? []);
		for (const a of actions) {
			// Dynamic entries can drift (a factory minting an action whose id
			// the module no longer declares, or a malformed shape): skip them
			// rather than publishing a broken button.
			if (
				!(a instanceof Object) ||
				typeof a.id !== "string" ||
				!a.id ||
				typeof a.label !== "string" ||
				typeof a.method !== "string" ||
				!methods.has(a.method)
			)
				continue;
			out.push({
				...a,
				key: dashboardActionKey(m.id, a.id),
				module: m.id,
				moduleTitle: m.title,
			});
		}
	}
	return out;
}
