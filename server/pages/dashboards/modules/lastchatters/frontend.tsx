// Lastchatters dashboard widget — the last chatters list: each channel's
// chatters whose last message is within the configured time window, newest
// first. The names and timestamps are folded client-side from the providers'
// `*.chat` frames (every dashboard viewer receives them); the hub only keeps
// the channels attached, and the snapshot warm-starts a fresh dashboard.

import { Badge } from "@ui/components/";
import { t } from "@ui/i18n";
import m from "mithril";
import type { ChatLive } from "../../../../../shared/channel_providers/types";
import { parseChannelSpec } from "../../../../../shared/channel_providers/config";
import type {
	ChannelWidgetModule,
	WidgetContext,
} from "../../../../../shared/contracts/frontend_module";
import type { ServerDashboardWidget } from "../../../../../shared/contracts/wire";
import {
	LASTCHATTERS_CONFIG_FIELDS,
	lastChattersSpecFromEvent,
	lastChattersSpecsFromConfig,
	lastChattersWindowMinutesFromConfig,
} from "./config";
import "./styles.css";

/** One tracked chatter: display name + last-message epoch ms. */
interface Chatter {
	name: string;
	ts: number;
}

/** Per channel spec: lowercased username → the chatter entry. */
const chatters = new Map<string, Map<string, Chatter>>();

function track(spec: string, line: ChatLive): void {
	const username = (line.username ?? "").trim();
	if (!username) return;
	let users = chatters.get(spec);
	if (!users) {
		users = new Map();
		chatters.set(spec, users);
	}
	const key = username.toLowerCase();
	const previous = users.get(key);
	const ts = line.ts ?? Date.now();
	// Keep the newest message per user (frames may arrive out of order).
	if (!previous || ts >= previous.ts) users.set(key, { name: username, ts });
}

/** The list re-renders at least this often even without chat traffic: stale
 * entries drop out of the window and the relative-time labels age. */
const REFRESH_TICK_MS = 30_000;
/** Chat messages schedule a redraw at most once per second (trailing edge),
 * so busy chats stay near-realtime without a redraw per message. */
const MESSAGE_FLUSH_MS = 1_000;
let expireTimer: ReturnType<typeof setInterval> | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function pruneStale(): void {
	const now = Date.now();
	for (const users of chatters.values())
		for (const [key, chatter] of users) {
			// Prune generously: anything older than the widest default window.
			if (now - chatter.ts > 24 * 60 * 60_000) users.delete(key);
		}
}

/** Queue a redraw for the next batch of chat messages (trailing edge). */
function scheduleFlush(): void {
	if (flushTimer) return;
	flushTimer = setTimeout(() => {
		flushTimer = null;
		m.redraw();
	}, MESSAGE_FLUSH_MS);
}

function ensureExpireTimer(): void {
	if (expireTimer) return;
	expireTimer = setInterval(() => {
		pruneStale();
		m.redraw();
	}, REFRESH_TICK_MS);
}

function onFrame(event: string, data: unknown): void {
	if (event === "widget.snapshot") {
		const snapshot = data as {
			lastchatters?: Record<string, [string, number][]>;
		};
		for (const [spec, entries] of Object.entries(snapshot.lastchatters ?? {})) {
			let users = chatters.get(spec);
			if (!users) {
				users = new Map();
				chatters.set(spec, users);
			}
			for (const [name, ts] of entries) {
				const key = name.toLowerCase();
				const previous = users.get(key);
				if (!previous || ts >= previous.ts)
					users.set(key, { name, ts });
			}
		}
		return;
	}
	if (!event.endsWith(".chat")) return;
	const frame = data as {
		channel?: string;
		message?: ChatLive;
		messages?: ChatLive[];
	};
	if (!frame.channel) return;
	// The event is platform-tagged (`youtube.chat`); the payload carries only
	// the channel — rebuild the `<platform>:<channel>` spec the config and
	// snapshots use, or the folded entries never match the configured specs.
	const spec = lastChattersSpecFromEvent(event, frame.channel);
	if (!spec) return;
	let tracked = false;
	if (frame.message) {
		track(spec, frame.message);
		tracked = true;
	}
	// A reconnect re-delivers the provider's rolling buffer (newest first).
	for (const line of frame.messages ?? []) {
		track(spec, line);
		tracked = true;
	}
	if (tracked) scheduleFlush();
}

function configuredSpecs(w: ServerDashboardWidget): string[] {
	return lastChattersSpecsFromConfig(w.config).filter(
		(spec): spec is string => spec !== null,
	);
}

/** Display label for a channel spec (`<platform>:<channel>`). */
function specLabel(spec: string): string {
	const parsed = parseChannelSpec(spec);
	if (!parsed) return spec;
	return `${t(`lastchatters.${parsed.platform}`, { defaultValue: parsed.platform })} ${parsed.channel}`;
}

/** Relative age of a last message ("před 10 minutami", "vor 2 Stunden", …). */
function formatAgo(ts: number): string {
	const seconds = Math.max(0, Math.floor((Date.now() - ts) / 1000));
	if (seconds < 60) return t("lastchatters.time.just_now");
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60)
		return t("lastchatters.time.minutes", { count: minutes });
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return t("lastchatters.time.hours", { count: hours });
	return t("lastchatters.time.days", { count: Math.floor(hours / 24) });
}

/** The chatters of one spec active within the window, newest first. */
function activeChattersOf(spec: string, windowMs: number): Chatter[] {
	const users = chatters.get(spec);
	if (!users) return [];
	const cutoff = Date.now() - windowMs;
	return [...users.values()]
		.filter((chatter) => chatter.ts >= cutoff)
		.sort((a, b) => b.ts - a.ts);
}

function badge(w: ServerDashboardWidget, _ctx: WidgetContext): m.Vnode {
	const specs = configuredSpecs(w);
	if (specs.length === 0)
		return <Badge text={t("dash.widget_not_configured")} kind="warn" />;
	ensureExpireTimer();
	const windowMs = lastChattersWindowMinutesFromConfig(w.config) * 60_000;
	const total = specs.reduce(
		(sum, spec) => sum + activeChattersOf(spec, windowMs).length,
		0,
	);
	if (total === 0) return <Badge text={t("dash.widget_waiting")} kind="warn" />;
	return <Badge text={total.toLocaleString()} kind="on" />;
}

function body(w: ServerDashboardWidget, _ctx: WidgetContext): m.Children {
	const specs = configuredSpecs(w);
	if (specs.length === 0)
		return <p class="muted">{t("dash.widget_not_configured")}</p>;
	ensureExpireTimer();

	const windowMs = lastChattersWindowMinutesFromConfig(w.config) * 60_000;
	const sections = specs.map((spec) => ({
		spec,
		chatters: activeChattersOf(spec, windowMs),
	}));
	if (sections.every((section) => section.chatters.length === 0))
		return <p class="muted">{t("lastchatters.empty")}</p>;

	return (
		<div class="lastchatters">
			{sections.map(({ spec, chatters: list }) => (
				<div class="lastchatters-channel" key={spec}>
					<div class="lastchatters-channel-label">{specLabel(spec)}</div>
					{list.length === 0 ? (
						<div class="lastchatters-empty muted">
							{t("lastchatters.empty")}
						</div>
					) : (
						<ul class="lastchatters-list">
							{list.map((chatter) => (
								<li key={chatter.name.toLowerCase()}>
									<span class="lastchatters-name">{chatter.name}</span>
									<span class="lastchatters-time">
										{formatAgo(chatter.ts)}
									</span>
								</li>
							))}
						</ul>
					)}
				</div>
			))}
		</div>
	);
}

const lastChattersModule: ChannelWidgetModule<ServerDashboardWidget> = {
	id: "lastchatters",
	kind: "widget",
	widgetTypes: ["lastchatters"],
	defaultSize: { w: 3, h: 3 },
	configFields: LASTCHATTERS_CONFIG_FIELDS,
	body,
	badge,
	onFrame,
};

export default lastChattersModule;