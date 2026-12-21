import type { ChannelHub } from "@shared/contracts/backend_module";
import type {
	ServerDashboard,
	WidgetConfigField,
} from "@shared/contracts/wire";
import { ALL_MODULES } from "@shared/registry_modules";

// ---------------------------------------------------------------------------
// Dashboard widget hub (channel widgets — device-independent).
//
// One hub instance per widget type serves every widget of that type; wired
// generically from each widget module's `hub` field.
// ---------------------------------------------------------------------------

interface WidgetEntry {
	type: string;
	snapshotKey: string;
	configFields: readonly WidgetConfigField[];
	spec: (
		config: Record<string, string> | undefined,
	) => readonly (string | null)[];
	create: (publish: (msg: string) => void) => ChannelHub;
	hub: ChannelHub | null;
}

const WIDGETS: WidgetEntry[] = ALL_MODULES.flatMap((m) =>
	m.hub
		? [
				{
					type: m.hub.widgetType,
					snapshotKey: m.hub.snapshotKey,
					configFields: m.hub.configFields,
					spec: m.hub.channelSpec,
					create: m.hub.create,
					hub: null,
				},
			]
		: [],
);

/** Whether `type` is a device-independent (channel) widget type. */
export const isChannelWidgetType = (type: string): boolean =>
	WIDGETS.some((w) => w.type === type);

/** Config parameter names per widget type (server validation + dashboard editor). */
export const widgetConfigFields = (
	type: string,
): readonly WidgetConfigField[] =>
	WIDGETS.find((w) => w.type === type)?.configFields ?? [];

/** Wire the channel widget backends to the dashboard websocket topic. */
export function initWidgetHub(publish: (msg: string) => void): void {
	for (const w of WIDGETS) w.hub = w.create(publish);
}

/** The channel specs one widget config subscribes to (`[]` for a
 * non-channel widget type); the dashboards write path diffs these to spot
 * a widget's channel changing. */
export function widgetChannelSpecsForConfig(
	type: string,
	config: Record<string, string> | undefined,
): readonly (string | null)[] {
	return WIDGETS.find((w) => w.type === type)?.spec(config) ?? [];
}

/** Sync the widget backends with the channel widgets' data sources. The
 * channel widgets draw their channels from the projects' global channel
 * definitions: with `channelsOf`, a type's specs are the union of every
 * project that has a widget of that type's channels (`<platform>:<channel>`
 * specs). Without it (tests, legacy callers) the specs come from the widget
 * configs via each type's `channelSpec`. */
export function syncWidgetHub(
	dashboards: ServerDashboard[],
	channelsOf?: (project: string) => readonly string[],
): void {
	for (const w of WIDGETS) {
		const widgets = dashboards.flatMap((dashboard) =>
			dashboard.widgets.filter((widget) => widget.type === w.type),
		);
		const configs = widgets.map((widget) => widget.config);
		const channels = new Set<string>();
		if (channelsOf) {
			const seen = new Set<string>();
			for (const dashboard of dashboards) {
				if (!dashboard.widgets.some((widget) => widget.type === w.type))
					continue;
				const project = dashboard.project ?? "";
				if (!project || seen.has(project)) continue;
				seen.add(project);
				for (const spec of channelsOf(project)) if (spec) channels.add(spec);
			}
		} else {
			for (const spec of widgetChannelSpecs(dashboards, w.type, w.spec))
				channels.add(spec);
		}
		w.hub?.sync(channels, configs);
	}
}

/** Latest per-type samples for warm-starting a dashboard viewer. */
export function widgetHubSnapshot(
	specs?: ReadonlySet<string>,
): Record<string, Record<string, unknown>> {
	const out: Record<string, Record<string, unknown>> = {};
	for (const w of WIDGETS) {
		const snapshot = w.hub?.snapshot() ?? {};
		out[w.snapshotKey] = specs
			? Object.fromEntries(
					Object.entries(snapshot).filter(([spec]) => specs.has(spec)),
				)
			: snapshot;
	}
	return out;
}

/** A viewer started needing a channel-widget type's channels (refcounted). */
export function acquireWidgetChannels(type: string, specs: string[]): void {
	WIDGETS.find((w) => w.type === type)?.hub?.acquire?.(specs);
}

/** A viewer stopped needing a channel-widget type's channels. */
export function releaseWidgetChannels(type: string, specs: string[]): void {
	WIDGETS.find((w) => w.type === type)?.hub?.release?.(specs);
}

/** Stop the widget hub (server shutdown). */
export function destroyWidgetHub(): void {
	for (const w of WIDGETS) {
		w.hub?.destroy();
		w.hub = null;
	}
}

/** Channels to keep attached, from one type's dashboard widgets. A widget can
 * contribute several (the merged chat widget, one spec per platform channel). */
export function widgetChannelSpecs(
	dashboards: ServerDashboard[],
	type: string,
	spec: (
		config: Record<string, string> | undefined,
	) => readonly (string | null)[],
): Set<string> {
	const channels = new Set<string>();
	for (const dash of dashboards)
		for (const w of dash.widgets) {
			if (w.type !== type) continue;
			for (const name of spec(w.config)) if (name) channels.add(name);
		}
	return channels;
}
