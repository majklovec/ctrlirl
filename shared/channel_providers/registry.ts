/*
 * Shared channel provider registry — one instance per process, the single
 * door to the platform chat connections. Every channel widget hub (chat,
 * chatters) refcounts its specs here instead of owning providers, so a
 * channel referenced by several widgets (or kept up by an overlay viewer)
 * stays attached exactly once and drops when the last holder releases it.
 *
 * The registry also owns active-chatter tracking: each delivered message
 * refreshes its sender's last-message time; a timer recomputes the count of
 * users active within the configured window and publishes `chat.chatters`
 * frames whenever a channel's count changes. The snapshot carries the current
 * counts for warm-starting viewers.
 */

import { logger } from "../logger";
import {
	DEFAULT_CHATTER_WINDOW_MINUTES,
	MAX_CHATTER_WINDOW_MINUTES,
	parseChannelSpec,
} from "./config";
import { ChatProvider } from "./base";
import { eventFrame } from "./types";
import { KickChatProvider } from "./kick";
import { TiktokChatProvider } from "./tiktok";
import { TwitchChatProvider } from "./twitch";
import { YoutubeChatProvider } from "./youtube";
import type { ChatLive, ChatSnapshotEntry, PublishFn } from "./types";

/** How often the registry recomputes and publishes the active-chatter counts
 * even without chat traffic (chatters leave the window as their messages age). */
export const CHATTER_POLL_MS = 15_000;

/** Trailing throttle: after a chat message the counts republish at most once
 * per second, so busy chats stay near-realtime without frame floods. */
export const CHATTER_FLUSH_MS = 1_000;

/** Build one provider for a spec key (`<platform>:<channel>`). */
function providerFor(
	spec: string,
	publish: PublishFn,
	onMessage: (line: ChatLive) => void,
): ChatProvider | null {
	const parts = parseChannelSpec(spec);
	if (!parts) return null;
	switch (parts.platform) {
		case "youtube":
			return new YoutubeChatProvider(parts.channel, publish, onMessage);
		case "twitch":
			return new TwitchChatProvider(parts.channel, publish, onMessage);
		case "tiktok":
			return new TiktokChatProvider(parts.channel, publish, onMessage);
		case "kick":
			return new KickChatProvider(parts.channel, publish, onMessage);
		default:
			return null;
	}
}

class ChannelProviderRegistry {
	/** Refcounted live providers per spec. */
	#providers = new Map<string, ChatProvider>();
	/** Per-spec viewer reference counts (dashboard hubs + overlay viewers). */
	#refs = new Map<string, number>();
	/** Per-holder requested active windows (minutes); the effective window is
	 * the widest request, so every holder sees at least its own window. */
	#windows = new Map<string, number>();
	/** Per spec: lowercased username (dedupe key) → display name + last-message
	 * epoch ms; the original casing is kept for display. */
	#chatters = new Map<string, Map<string, { name: string; ts: number }>>();
	/** Last count published per spec (frames go out only on a change). */
	#lastChatters = new Map<string, number>();
	#publish: PublishFn | null = null;
	#chatterTimer: ReturnType<typeof setInterval> | null = null;
	/** Pending trailing flush of the message-driven chatter updates. */
	#flushTimer: ReturnType<typeof setTimeout> | null = null;

	/** The publisher frames go out through (the first `acquire` wins; every
	 * widget hub publishes to the same dashboard topic). */
	#publisher(): PublishFn | null {
		return this.#publish;
	}

	/** One holder's requested active-chatter window (minutes); invalid values
	 * fall back to the default. Holders: the chatters and lastchatters hubs. */
	setChatterWindow(holder: string, minutes: unknown): void {
		const value = Number(minutes);
		this.#windows.set(
			holder,
			Number.isFinite(value) &&
				value >= 1 &&
				value <= MAX_CHATTER_WINDOW_MINUTES
				? value
				: DEFAULT_CHATTER_WINDOW_MINUTES,
		);
	}

	/** Drop a holder's window request (its hub is gone). */
	clearChatterWindow(holder: string): void {
		this.#windows.delete(holder);
	}

	/** The effective window in minutes: the widest holder request. */
	chatterWindow(): number {
		return Math.max(
			DEFAULT_CHATTER_WINDOW_MINUTES,
			...this.#windows.values(),
		);
	}

	/** Hold these specs attached (idempotent per caller batch). */
	acquire(specs: Iterable<string>, publish?: PublishFn): void {
		if (publish && !this.#publish) this.#publish = publish;
		for (const spec of new Set(specs)) {
			this.#refs.set(spec, (this.#refs.get(spec) ?? 0) + 1);
			this.#start(spec);
		}
	}

	/** Release these specs (a count below zero clamps to zero). */
	release(specs: Iterable<string>): void {
		for (const spec of new Set(specs)) {
			const n = (this.#refs.get(spec) ?? 0) - 1;
			if (n <= 0) this.#refs.delete(spec);
			else this.#refs.set(spec, n);
			if (!this.#refs.has(spec)) this.#stop(spec);
		}
	}

	#start(spec: string): void {
		if (this.#providers.has(spec)) return;
		const provider = providerFor(spec, this.#publisher() ?? (() => {}), (line) =>
			this.#trackMessage(spec, line),
		);
		if (!provider) {
			logger.warn({ spec }, "Bad channel spec");
			return;
		}
		this.#providers.set(spec, provider);
		this.#ensureChatterTimer();
		provider.start();
	}

	#stop(spec: string): void {
		const provider = this.#providers.get(spec);
		if (!provider) return;
		this.#providers.delete(spec);
		this.#chatters.delete(spec);
		if (this.#lastChatters.get(spec) !== 0) {
			this.#lastChatters.set(spec, 0);
			this.#publishChatters(spec, 0);
		}
		provider.stop();
	}

	startedChannels(): string[] {
		return [...this.#providers.keys()];
	}

	/** Rolling history (newest first) per channel plus transport state. */
	snapshot(): Record<string, ChatSnapshotEntry> {
		const out: Record<string, ChatSnapshotEntry> = {};
		for (const [spec, provider] of this.#providers)
			out[spec] = { ...provider.snapshot(), chatters: this.activeChatters(spec) };
		return out;
	}

	/** Current active-chatter count per started channel. */
	chatterSnapshot(): Record<string, number> {
		const out: Record<string, number> = {};
		for (const spec of this.#providers.keys())
			out[spec] = this.activeChatters(spec);
		return out;
	}

	// ---------------------------------------------------------- active chatters

	/** Record one delivered message as this user's latest activity. */
	#trackMessage(spec: string, line: ChatLive): void {
		const username = (line.username ?? "").trim();
		if (!username) return;
		let users = this.#chatters.get(spec);
		if (!users) {
			users = new Map();
			this.#chatters.set(spec, users);
		}
		const key = username.toLowerCase();
		const previous = users.get(key);
		const ts = line.ts ?? Date.now();
		// Keep the newest message per user (frames may arrive out of order).
		if (!previous || ts >= previous.ts) users.set(key, { name: username, ts });
		this.#scheduleChatterFlush();
	}

	/** Queue a chatter-count republish (trailing edge, at most once per
	 * CHATTER_FLUSH_MS) so the counts follow chat messages in near realtime. */
	#scheduleChatterFlush(): void {
		if (this.#flushTimer) return;
		this.#flushTimer = setTimeout(() => {
			this.#flushTimer = null;
			this.#publishChatterUpdates();
		}, CHATTER_FLUSH_MS);
	}

	/** The chatters active within `windowMinutes` (default: the effective
	 * window), newest message first: `[username, lastMessageAt]` pairs with
	 * the username in its original casing. */
	recentChatters(
		spec: string,
		windowMinutes = this.chatterWindow(),
	): [string, number][] {
		const users = this.#chatters.get(spec);
		if (!users) return [];
		const cutoff = Date.now() - windowMinutes * 60_000;
		const active: [string, number][] = [];
		for (const [key, chatter] of users) {
			if (chatter.ts >= cutoff) active.push([chatter.name, chatter.ts]);
			else users.delete(key);
		}
		return active.sort((a, b) => b[1] - a[1]);
	}

	/** Distinct users whose last message is within the effective window. */
	activeChatters(spec: string): number {
		return this.recentChatters(spec).length;
	}

	#publishChatters(spec: string, active: number): void {
		this.#publisher()?.(eventFrame("chat.chatters", { channel: spec, chatters: active }));
	}

	/** Publish the current count for every started spec whose count changed. */
	#publishChatterUpdates(): void {
		for (const spec of this.#providers.keys()) {
			const active = this.activeChatters(spec);
			if (this.#lastChatters.get(spec) === active) continue;
			this.#lastChatters.set(spec, active);
			this.#publishChatters(spec, active);
		}
	}

	/** Publish every started spec's current count unconditionally: the graph
	 * widgets sample from these frames, so a steady count must still advance
	 * their timelines (the message-driven flush stays change-based). */
	#publishChatterTick(): void {
		for (const spec of this.#providers.keys()) {
			const active = this.activeChatters(spec);
			this.#lastChatters.set(spec, active);
			this.#publishChatters(spec, active);
		}
	}

	#ensureChatterTimer(): void {
		if (this.#chatterTimer) return;
		this.#chatterTimer = setInterval(
			() => this.#publishChatterTick(),
			CHATTER_POLL_MS,
		);
	}

	/** Release everything (server shutdown). */
	destroy(): void {
		for (const spec of this.startedChannels()) {
			this.#refs.delete(spec);
			this.#stop(spec);
		}
		this.#refs.clear();
		if (this.#chatterTimer) clearInterval(this.#chatterTimer);
		this.#chatterTimer = null;
		if (this.#flushTimer) clearTimeout(this.#flushTimer);
		this.#flushTimer = null;
		this.#chatters.clear();
		this.#lastChatters.clear();
		this.#windows.clear();
		this.#publish = null;
	}
}

/** The process-wide provider registry (one connection per channel spec). */
export const channelProviders = new ChannelProviderRegistry();