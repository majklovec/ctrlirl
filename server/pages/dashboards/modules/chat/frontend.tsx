/** @jsx m */
// Chat frontend — dashboard widget for the chat channel module.
// Self-contained: owns its per-channel live map, fed by dashboard websocket
// frames it cares about; the core only forwards frames through onFrame().

import { ChatFeedView, platformStatusIcon } from "@ui/chat/feed";
import { Badge } from "@ui/components/";
import { currentLanguage, t } from "@ui/i18n";
import m from "mithril";
import { definitionSpecs } from "../../../../../shared/channel_providers/config";
import {
	CHAT_BANNED_TYPE,
	type ChannelLive,
	type ChatLive,
	type ChatPlatform,
} from "../../../../../shared/channel_providers/types";
import type {
	ChannelWidgetModule,
	WidgetContext,
} from "../../../../../shared/contracts/frontend_module";
import type { ServerDashboardWidget } from "../../../../../shared/contracts/wire";
import {
	bannedMessagesFromConfig,
	CHAT_CONFIG_FIELDS,
	CHAT_ZOOM_REM_STEPS,
	chatBadgesFromConfig,
	chatOrderFromConfig,
	chatPlatformIconsFromConfig,
	chatTimestampsFromConfig,
	chatTtsConfig,
	chatTtsShouldSpeak,
	chatZoomRemFromConfig,
	historyLengthFromConfig,
} from "./config";
import {
	banSpeech,
	enqueueSpeech,
	ensureVoices,
	initTts,
	isReady,
	setRate,
	speechVoices,
	stopSpeech,
	voiceName,
} from "./tts";
import "./styles.css";

/** Live chat buffer size per channel; matches the backend rolling buffer. */
const CAP = 500;

// ── Czech TTS: widget config cache and status (module-scoped) ─────────────
// `onFrame` carries no widget, so the latest config is cached from `body()`
// (once per render). TTS state itself is global in `tts.ts` — one queue and
// one voice shared across every chat widget on the dashboard.
let cachedConfig: Record<string, string> | undefined;
let ttsEnabled = false;
let ttsReady = false;

/** Wire the speech queue to the current widget's config (per render). */
function ttsSync(w: ServerDashboardWidget): void {
	const cfg = chatTtsConfig(w.config);
	cachedConfig = w.config;
	if (cfg.enabled !== ttsEnabled) {
		ttsEnabled = cfg.enabled;
		// TTS was switched off — silence the queue and the in-flight speech.
		if (!ttsEnabled) stopSpeech();
	} else if (ttsEnabled) {
		setRate(cfg.rate);
		// The voice list arrives async; refresh the status flag once it is.
		initTts(cfg.voice).then(() => {
			ttsReady = isReady();
			m.redraw();
		});
		ttsReady = isReady();
	}
}

/** The browser's full voice list for the `ttsVoice` select — voices of the
 * current UI language first, then the rest (browser order preserved inside
 * each group). Empty while the list is still loading. */
function ttsVoiceOptions(): string[] {
	const lang = currentLanguage();
	const base = (l: string): string => l.split(/[-_]/)[0].toLowerCase();
	const all = speechVoices();
	return [
		...all.filter((v) => base(v.lang) === lang),
		...all.filter((v) => base(v.lang) !== lang),
	].map((v) => v.name);
}

// ── Text zoom (the widget's `textZoom` config parameter) ──────────────────
// The header's −/+ buttons step the feed font size through
// `CHAT_ZOOM_REM_STEPS` and write the chosen size into the widget's config,
// which the dashboard stores with the layout (via the context's save hook).
/** Index of the current zoom step in `CHAT_ZOOM_REM_STEPS` (0 = default). */
function zoomStepOf(w: FeedWidget): number {
	return Math.max(
		0,
		CHAT_ZOOM_REM_STEPS.indexOf(
			chatZoomRemFromConfig(w.config) as (typeof CHAT_ZOOM_REM_STEPS)[number],
		),
	);
}

/** Step the widget's `textZoom` config and persist it (clamped at both
 * ends); `undefined` when no dashboard page owns the save path. */
function zoomAdjust(w: FeedWidget, ctx: WidgetContext, delta: 1 | -1): void {
	const step = Math.min(
		CHAT_ZOOM_REM_STEPS.length - 1,
		Math.max(0, zoomStepOf(w) + delta),
	);
	w.config = {
		...(w.config ?? {}),
		textZoom: String(CHAT_ZOOM_REM_STEPS[step]),
	};
	ctx.saveConfig?.();
}

type ChatSpec = { platform: ChatPlatform; spec: string };
type FeedWidget = Pick<ServerDashboardWidget, "id" | "config">;
type MergedLine = {
	line: ChatLive;
	key: string;
	platform: ChatPlatform;
	/** The line was removed by moderation (struck-through per config). */
	banned: boolean;
};

/** One `<platform>:<channel>` spec for each of the project's global channel
 * definitions (deduped, empty handles dropped). */
function chatSpecsOf(ctx: WidgetContext): ChatSpec[] {
	return definitionSpecs(ctx.channels).map((spec) => ({
		platform: spec.slice(0, spec.indexOf(":")) as ChatPlatform,
		spec,
	}));
}

/** Live data accumulated from dashboard websocket frames. */
const live = new Map<string, ChannelLive>();

const liveFor = (spec: string): ChannelLive => {
	let channel = live.get(spec);

	if (!channel) {
		channel = { chat: [] };
		live.set(spec, channel);
	}

	return channel;
};

type ChatFrame =
	| { channel?: string; message: ChatLive }
	| { channel?: string; reconnect: boolean; messages: ChatLive[] }
	| { channel?: string; banned: { ids: (string | number)[] } }
	| { channel?: string; disconnected: boolean };

const CHAT_EVENTS = new Set([
	"youtube.chat",
	"twitch.chat",
	"tiktok.chat",
	"kick.chat",
]);

/** Fold chat-related dashboard websocket frames into live state. */
function onFrame(event: string, data: unknown): void {
	if (event === "widget.snapshot") {
		const snapshot = data as {
			chat?: Record<string, { connected?: boolean; messages?: ChatLive[] }>;
		};

		for (const [spec, channel] of Object.entries(snapshot.chat ?? {})) {
			const target = liveFor(spec);
			target.connected = channel.connected;
			target.chat = (channel.messages ?? []).slice(0, CAP);
		}

		return;
	}

	if (!CHAT_EVENTS.has(event)) return;

	const frame = data as ChatFrame;
	if (!frame.channel) return;

	// The event is platform-tagged; the channel itself is not.
	const platform = event.slice(0, event.indexOf("."));
	const target = liveFor(`${platform}:${frame.channel}`);

	if ("message" in frame) {
		// The same message can reach the shared live map from two sources
		// (the dashboard widget's frame and a scene element's socket):
		// drop any buffered copy of it before prepending the fresh one.
		const id = `${platform}:${frame.message.id}`;
		const rest = (target.chat ?? []).filter(
			(line) => `${platform}:${line.id}` !== id,
		);
		target.chat = [frame.message, ...rest].slice(0, CAP);

		// Read the new message out loud (the batch snapshot frames don't). The
		// speech id is namespaced per platform so a ban can cancel the exact
		// message even when platform id spaces overlap.
		if (
			cachedConfig &&
			chatTtsShouldSpeak(frame.message, chatTtsConfig(cachedConfig))
		) {
			const username = (frame.message.username ?? "").trim();
			const text = (frame.message.text ?? "").trim();
			enqueueSpeech(
				`${platform}:${frame.message.id}`,
				username ? `${username} říká: ${text}` : text,
			);
		}
	} else if ("banned" in frame) {
		// A message was removed by moderation: flag it in the live buffer and
		// stop its in-flight (or queued) TTS immediately.
		const banned = new Set(frame.banned.ids.map((id) => `${platform}:${id}`));
		for (const line of target.chat ?? []) {
			if (banned.has(`${platform}:${line.id}`)) line.type = CHAT_BANNED_TYPE;
		}
		for (const id of frame.banned.ids) {
			banSpeech(`${platform}:${id}`);
		}
	} else if ("messages" in frame) {
		target.chat = frame.messages.slice(0, CAP);
		target.connected = true;
	} else if ("disconnected" in frame) {
		target.connected = false;
	}
}

/** Merge configured channels, newest first by timestamp, and cap history.
 * Banned lines are dropped when the widget is set to `hide`, kept (flagged)
 * when set to `strike`. */
function mergedLines(
	w: Pick<FeedWidget, "config">,
	specs: ChatSpec[],
): MergedLine[] {
	const hideBanned = bannedMessagesFromConfig(w.config) === "hide";
	const all: MergedLine[] = [];

	for (const { platform, spec } of specs) {
		for (const line of live.get(spec)?.chat ?? []) {
			const banned = line.type === CHAT_BANNED_TYPE;
			if (banned && hideBanned) continue;
			all.push({
				line,
				key: `${platform}:${line.id}`,
				platform,
				banned,
			});
		}
	}

	all.sort((a, b) => (b.line.ts ?? 0) - (a.line.ts ?? 0));

	const cut = all.slice(0, Math.max(1, historyLengthFromConfig(w.config)));

	// "bottom" means oldest first and newest at the bottom.
	if (chatOrderFromConfig(w.config) === "bottom") cut.reverse();

	return cut;
}

/** Status badge: one icon per configured platform, green when its channel is
 * connected, red while disconnected. */
function badge(w: ServerDashboardWidget, ctx: WidgetContext): m.Vnode {
	const specs = chatSpecsOf(ctx);

	if (!specs.length) {
		return <Badge text={t("dash.widget_not_configured")} kind="warn" />;
	}

	const step = zoomStepOf(w);

	return (
		<span class="chat-status">
			{specs.map(({ platform, spec }) => {
				const connected = live.get(spec)?.connected === true;
				return (
					<span
						class={`chat-status-icon ${connected ? "on" : "off"}`}
						key={platform}
						title={`${platform} · ${connected ? t("dev.badge.online") : t("dev.badge.offline")}`}
					>
						{m.trust(platformStatusIcon(platform))}
					</span>
				);
			})}

			{/* 🔇 TTS off · 🔊 on (dimmed until the Czech voice is ready) */}
			<span
				class={`chat-status-icon chat-tts ${ttsReady ? "on" : "off"}`}
				title={
					ttsEnabled
						? ttsReady
							? `${t("chat.tts.on")} · ${voiceName()}`
							: t("chat.tts.waiting")
						: t("chat.tts.off")
				}
			>
				{ttsEnabled ? "🔊" : "🔇"}
			</span>

			{/* Feed text zoom: − shrinks, + grows (clamped at both ends). */}
			<button
				class="chat-zoom"
				title={t("chat.zoom.out")}
				aria-label={t("chat.zoom.out")}
				disabled={step === 0}
				onclick={(e: Event) => {
					e.stopPropagation();
					zoomAdjust(w, ctx, -1);
				}}
			>
				−
			</button>
			<button
				class="chat-zoom"
				title={t("chat.zoom.in")}
				aria-label={t("chat.zoom.in")}
				disabled={step === CHAT_ZOOM_REM_STEPS.length - 1}
				onclick={(e: Event) => {
					e.stopPropagation();
					zoomAdjust(w, ctx, 1);
				}}
			>
				+
			</button>
		</span>
	);
}

// Stop the speech when the page is closed (the queue is global, so one
// listener per chat widget is not needed).
if (typeof addEventListener === "function") {
	addEventListener("beforeunload", stopSpeech);
}

/** The merged feed for every channel the project defines. */
function body(w: ServerDashboardWidget, ctx: WidgetContext): m.Children {
	ttsSync(w);
	return chatFeed(w, ctx);
}

/** Shared rendering without dashboard chrome or TTS side effects. */
export function chatFeed(
	w: FeedWidget,
	ctx: WidgetContext,
	showEmpty = true,
): m.Children {
	const specs = chatSpecsOf(ctx);

	if (!specs.length) {
		return showEmpty ? (
			<p class="muted">{t("dash.widget_not_configured")}</p>
		) : null;
	}

	const lines = mergedLines(w, specs);

	if (!lines.length) {
		return showEmpty ? <p class="muted">{t("chat.empty")}</p> : null;
	}

	const showPlatformIcons = chatPlatformIconsFromConfig(w.config, specs.length);
	const bottom = chatOrderFromConfig(w.config) === "bottom";
	const showTimestamps = chatTimestampsFromConfig(w.config);
	const showBadges = chatBadgesFromConfig(w.config);
	const feedKey = `chat-feed:${specs.map((spec) => spec.spec).join(",")}`;

	return m(ChatFeedView, {
		key: feedKey,
		feedKey,
		failureScope: "dashboard",
		lines: lines.map(({ line, key, platform, banned }) => ({
			key,
			platform,
			ts: line.ts,
			username: line.username,
			color: line.color,
			text: line.text,
			badges: line.badges,
			banned,
		})),
		bottom,
		showPlatformIcons,
		showTimestamps,
		showBadges,
		fontSizeRem: chatZoomRemFromConfig(w.config),
	});
}

const chatModule: ChannelWidgetModule<ServerDashboardWidget> = {
	id: "chat",
	kind: "widget",
	widgetTypes: ["chat"],
	defaultSize: { w: 3, h: 8 },
	minSize: { w: 1, h: 1 },
	configFields: CHAT_CONFIG_FIELDS,
	/** `ttsVoice` is a dynamic select — the browser's voices, UI language first. */
	configSelectOptions(name: string): string[] | undefined {
		if (name !== "ttsVoice") return undefined;
		// The list loads async; refresh the open config form once it arrives.
		ensureVoices().then(() => m.redraw());
		return ttsVoiceOptions();
	},
	body,
	badge,
	onFrame,
};

export default chatModule;
