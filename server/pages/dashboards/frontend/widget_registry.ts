import { collectFrontendRegistrations, FRONTS } from "@ui/module_registry";
import manifest from "../../../../generated/widgets.frontend";
import type {
    ChannelWidgetModule,
    DeviceDashboardWidget,
    FleetDashboardWidget,
} from "../../../../shared/contracts/frontend_module";
import type {
    DeviceSummary,
    WidgetConfigField,
} from "../../../../shared/contracts/wire";

const registrations = [...FRONTS, ...collectFrontendRegistrations(manifest)];
const channelWidgets = registrations.filter((mod) => mod.kind === "widget");
const channelWidgetByType = new Map<string, ChannelWidgetModule>();
const fleetWidgets = new Map<string, FleetDashboardWidget>();

const deviceWidgets = registrations.flatMap((module) =>
    module.kind === "device-card" || module.kind === "dashboard"
        ? (module.dashboardWidgets ?? []).map((widget) => ({ module, widget }))
        : [],
);
for (const mod of registrations) {
    if (mod.kind === "widget") {
        for (const type of mod.widgetTypes ?? []) channelWidgetByType.set(type, mod);
    } else if (mod.kind === "dashboard") {
        for (const widget of mod.fleetWidgets ?? []) fleetWidgets.set(widget.type, widget);
    }
}

export function deviceWidgetsForType(type: string, device: DeviceSummary) {
    return deviceWidgets.filter(
        ({ widget }) => widget.type === type && widget.available(device),
    );
}

export function deviceWidgetForType(type: string): DeviceDashboardWidget | undefined {
    return deviceWidgets.find(({ widget }) => widget.type === type)?.widget;
}

export function deviceWidgetTypesFor(device: DeviceSummary): string[] {
    const types = new Set<string>();
    for (const { widget } of deviceWidgets) {
        if (widget.available(device)) types.add(widget.type);
    }
    return [...types];
}

export function destroyDeviceWidget(type: string, widgetId: string): void {
    for (const { widget } of deviceWidgets) {
        if (widget.type === type) widget.destroy?.(widgetId);
    }
    fleetWidgetForType(type)?.destroy?.(widgetId);
}

export function fleetWidgetForType(type: string): FleetDashboardWidget | undefined {
    return fleetWidgets.get(type);
}

export function fleetWidgetTypes(): string[] {
    return [...fleetWidgets.keys()];
}

export function widgetModule(id: string): ChannelWidgetModule | undefined {
    return channelWidgets.find((mod) => mod.id === id);
}

export function widgetModuleForType(type: string): ChannelWidgetModule | undefined {
    return channelWidgetByType.get(type);
}

export function widgetModuleTypes(): string[] {
    return [...channelWidgetByType.keys()];
}

export function widgetConfigFieldsForType(type: string): readonly WidgetConfigField[] {
    return (
        widgetModuleForType(type)?.configFields ??
        fleetWidgetForType(type)?.configFields ??
        deviceWidgetForType(type)?.configFields ??
        []
    );
}

export function dispatchWidgetFrame(event: string, data: unknown): void {
    for (const mod of channelWidgets) mod.onFrame?.(event, data);
}
