/**
 * Shared channel wire/state types — the single vocabulary the chat, chatters
 * and stats dashboard widgets exchange over the dashboard websocket, plus the
 * provider contract the shared registry drives. The core reaches modules only
 * structurally (the registry validates the shape), so no type crosses a
 * module boundary directly.
 */

import { serializeEventFrame } from "../event_frame";

/** A sender badge (e.g. Kick subscriber / level / verified / channel badge).
 * Rendered as an image in the feed. `type` is the platform's identifier, `text`
 * a human label (used for the image's alt/tooltip), `count` an optional number
 * (e.g. subscription months), and `url` the badge artwork. The Kick provider
 * only emits badges that resolve to a `url` (Kick's chat art), so `url` is
 * effectively always present on the wire. */
export interface ChatBadge {
	type?: string;
	text?: string;
	count?: number;
	url?: string;
}

/** One chat message (platform message id used for deduplication). */
export interface ChatLive {
	id: string | number;
	username?: string;
	/** The sender's platform color (hex), for username display. */
	color?: string;
	text?: string;
	/** Sender badges, rendered before the username in the feed. */
	badges?: ChatBadge[];
	/** The message's classification; `banned` marks a message removed by the
	 * platform's moderation (shown struck-through or hidden per widget config). */
	type?: string;
	/** Message time (epoch ms) — where the platform provides it. */
	ts?: number;
}

/** `ChatLive.type` value marking a message removed by the platform's
 * moderation. The frontend renders these struck-through or hidden per the
 * widget's `bannedMessages` config, and stops any in-flight TTS for them. */
export const CHAT_BANNED_TYPE = "banned" as const;

/** The platform a live fragment / spec key refers to. Chat covers TikTok on
 * top of the three viewer-stats platforms. */
export type ChatPlatform = "youtube" | "twitch" | "tiktok" | "kick";

/** A hub spec: `<platform>:<channel>` (channel lowercased, no `@`). */
export type ChatSpec = `${ChatPlatform}:${string}`;

/** One channel's live state fragment on the wire (the chat feed folds these). */
export interface ChannelLive {
	/** the provider's socket/poller for this channel was open */
	connected?: boolean;
	chat?: ChatLive[];
}

/** One channel's registry snapshot entry: connection state, rolling messages
 * and the active-chatter count. */
export interface ChatSnapshotEntry {
	connected: boolean;
	messages: ChatLive[];
	/** Chatters whose last message is within the configured window. */
	chatters: number;
}

/** Per-channel registry snapshot, keyed by `<platform>:<channel>`. */
export type ChatSnapshot = Record<string, ChatSnapshotEntry>;

/** Channels to keep attached (spec keys). */
export type ChannelSpecs = Set<string>;

/** Deliver a serialized event frame to subscribers. */
export type PublishFn = (msg: string) => void;

/** Serialize an event frame for the module websockets. */
export const eventFrame = serializeEventFrame;

/** A config parameter: free text or a fixed-choice dropdown. */
export type WidgetConfigField =
	| string
	| { name: string; type: "select"; options: readonly string[] }
	| { name: string; type: "hidden" };