/*
 * Preview backend — the server-side declaration of the preview widget.
 * The widget embeds a platform's player in the browser and needs no server
 * data of its own, so its hub is a no-op: it exists so the shared widget
 * registry knows the type (dashboard API validation, default size and config
 * fields) and the widget snapshot stays well-formed.
 */
import type { ChannelHub } from "../../../../../shared/contracts/backend_module";
import { PREVIEW_CHANNEL_FIELD, PREVIEW_CONFIG_FIELDS } from "./config";

/** A hub without channels: the preview widget renders entirely client-side. */
class NoopChannelHub implements ChannelHub {
	sync(): void {}
	startedChannels(): string[] {
		return [];
	}
	snapshot(): Record<string, unknown> {
		return {};
	}
	destroy(): void {}
}

export default {
	id: "preview",
	kind: "widget" as const,
	title: "Preview",
	hub: {
		widgetType: "preview",
		snapshotKey: "preview",
		defaultSize: { w: 4, h: 4 },
		configFields: PREVIEW_CONFIG_FIELDS,
		// The channel comes from the widget's own config, not from the
		// project-wide channel hub (the widget previews exactly one channel).
		channelSpec: (config: Record<string, string> | undefined) =>
			config?.[PREVIEW_CHANNEL_FIELD] ? [config[PREVIEW_CHANNEL_FIELD]] : [],
		create: (): ChannelHub => new NoopChannelHub(),
	},
};
