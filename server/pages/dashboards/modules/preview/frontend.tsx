// Preview dashboard widget — a live video preview of one of the project's
// channels: the widget's config names a channel (`<platform>:<channel>`,
// chosen from the project's channel definitions) and the body embeds that
// platform's own player iframe — Twitch, Kick, YouTube or TikTok. No chat,
// no server traffic of its own: the module folds the feed's `project.channels`
// frames (which the socket delivers on open and on every change) to offer the
// channel list as the config select's dynamic options.

import { Badge } from "@ui/components/";
import { t } from "@ui/i18n";
// biome-ignore lint/style/useImportType: <explanation>
import m from "mithril";
import {
	definitionSpecs,
	parseChannelSpec,
} from "../../../../../shared/channel_providers/config";
import type {
	ChannelWidgetModule,
	WidgetContext,
} from "../../../../../shared/contracts/frontend_module";
import type { ServerDashboardWidget } from "../../../../../shared/contracts/wire";
import {
	PREVIEW_CHANNEL_FIELD as CHANNEL_FIELD,
	PREVIEW_CONFIG_FIELDS,
} from "./config";
import { previewEmbedUrl } from "./embed";
import "./styles.css";

// The widget's single config field: `<platform>:<channel>` of the project's
// channel definitions (dynamic options, see `configSelectOptions`). Its label
// is the shared `dash.widget_channel` key the other channel widgets use; the
// field list is shared with the backend declaration (server-side validation).

/** The project's channel definitions, folded from the feed (`project.channels`)
 * — the config form renders before the first page frame arrives, so the
 * select needs its own copy. */
let projectChannels: readonly { platform: string; channel: string }[] = [];

/** Localized platform name for badges and option hints. */
const platformLabel = (platform: string): string =>
	t(`preview.${platform}`, { defaultValue: platform });

/** The widget's configured channel spec (`""` when not configured). */
const configuredSpec = (w: ServerDashboardWidget): string =>
	(w.config?.[CHANNEL_FIELD] ?? "").trim();

/** The embed-player URL for the widget's configured spec, or `null` when the
 * platform cannot embed the stored channel value. */
function embedUrlOf(spec: string): string | null {
	const parsed = parseChannelSpec(spec);
	return parsed
		? previewEmbedUrl(parsed.platform, parsed.channel, window.location.hostname)
		: null;
}

function onFrame(event: string, data: unknown): void {
	if (event !== "project.channels") return;
	projectChannels =
		(data as { channels?: { platform: string; channel: string }[] }).channels ??
		[];
}

function badge(w: ServerDashboardWidget, ctx: WidgetContext): m.Vnode {
	const spec = configuredSpec(w);
	if (!spec)
		return <Badge text={t("dash.widget_not_configured")} kind="warn" />;
	if (ctx.channels.length > 0 && !definitionSpecs(ctx.channels).includes(spec))
		return (
			<Badge text={t("preview.gone", { spec })} kind="warn" label={spec} />
		);
	const parsed = parseChannelSpec(spec);
	if (!parsed || !embedUrlOf(spec))
		return <Badge text={t("preview.unsupported")} kind="warn" />;
	return <Badge text={platformLabel(parsed.platform)} kind="on" />;
}

function body(w: ServerDashboardWidget, ctx: WidgetContext): m.Children {
	const spec = configuredSpec(w);
	if (!spec) return <p class="muted">{t("dash.widget_not_configured")}</p>;
	if (ctx.channels.length > 0 && !definitionSpecs(ctx.channels).includes(spec))
		return <p class="muted">{t("preview.gone", { spec })}</p>;
	const url = embedUrlOf(spec);
	if (!url) return <p class="muted">{t("preview.unsupported")}</p>;
	return (
		<div class="preview">
			<iframe
				class="preview-frame"
				src={url}
				title={`${t("wtype.preview")} — ${spec}`}
				allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
				allowFullScreen
				loading="lazy"
			/>
		</div>
	);
}

const previewModule: ChannelWidgetModule<ServerDashboardWidget> = {
	id: "preview",
	kind: "widget",
	widgetTypes: ["preview"],
	defaultSize: { w: 4, h: 4 },
	// A preview can shrink to a single cell (1×1); the player keeps the
	// card's aspect.
	minSize: { w: 1, h: 1 },
	configFields: PREVIEW_CONFIG_FIELDS,
	/** `channel` is a dynamic select — the project's channel definitions as
	 * `<platform>:<channel>` specs (the feed fills them in; the labels render
	 * as the raw spec). */
	configSelectOptions(name: string): string[] | undefined {
		if (name !== CHANNEL_FIELD) return undefined;
		return definitionSpecs(projectChannels);
	},
	body,
	badge,
	onFrame,
};

export default previewModule;
