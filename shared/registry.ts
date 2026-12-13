/**
 * Backend module registry — the facade over the four registry parts:
 *
 *  - registry_modules.ts: discovery, validation and `ALL_MODULES`
 *    (the start-order list every other part builds on);
 *  - registry_roles.ts: role definitions validated against those modules;
 *  - registry_widgets.ts: device widget declarations + dashboard actions;
 *  - registry_widget_hub.ts: the channel-widget hub lifecycle.
 *
 * The import order below preserves the original evaluation order: modules
 * are discovered (and their log wording registered) first, then roles are
 * validated, then the widget declarations and hub are built from them.
 */

export type {
	BackendModule,
	DashboardAction,
	DashboardActionEntry,
	DashboardActions,
} from "./contracts/backend_module";

export {
	ALL_MODULES,
	allModules,
	moduleById,
	modulePage,
} from "./registry_modules";
export {
	defaultRole,
	isRegisteredRole,
	ROLES,
	registeredRoleIds,
	roleDefinitions,
} from "./registry_roles";
export {
	acquireWidgetChannels,
	destroyWidgetHub,
	initWidgetHub,
	isChannelWidgetType,
	releaseWidgetChannels,
	syncWidgetHub,
	widgetChannelSpecs,
	widgetChannelSpecsForConfig,
	widgetConfigFields,
	widgetHubSnapshot,
} from "./registry_widget_hub";
export {
	dashboardActionKey,
	dashboardActionsFor,
	deviceWidgetConfigFields,
	isFleetWidgetType,
	validateDeviceWidgetConfig,
	WIDGET_SIZES,
} from "./registry_widgets";
