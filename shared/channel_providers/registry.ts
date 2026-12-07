/*
 * Shared channel provider registry — one instance per process, the single
 * door to the platform chat connections. Every channel widget hub (chat,
 * chatters) refcounts its specs here instead of owning providers, so a
 * channel referenced by several widgets (or kept up by an overlay viewer)
 * stays attached exactly once and drops when the last holder releases it.
 *
 * The registry also owns chatter tracking: each delivered message refreshes
 * its sender's last-message time, and `chat.chatters` frames carry the raw
 * per-user activity (the full list, newest first). The window is a display
 * parameter of each widget — widgets filter the list by their own configured
 * window, so two widgets over the same channel with different windows never
 * fight over one global count.
 */

import { logger } from "../logger";
import { MAX_CHATTER_WINDOW_MINUTES, parseChannelSpec } from "./config";
import { ChatProvider } from "./base";
import { eventFrame } from "./types";
import { KickChatProvider } from "./kick/provider";
import { TiktokChatProvider } from "./tiktok/provider";
import { TwitchChatProvider } from "./twitch/provider";
import { YoutubeChatProvider } from "./youtube/provider";
import type { ChatLive, ChatSnapshotEntry, PublishFn } from "./types";

/** How often the registry republishes the chatter lists even without chat
 * traffic, so widgets can age entries out of their windows. */
export const CHATTER_POLL_MS = 15_000;

/** Trailing throttle: after a chat message the lists republish at most once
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
	/** Per spec: lowercased username (dedupe key) → display name + last-message
	 * epoch ms; the original casing is kept for display. */
	#chatters = new Map<string, Map<string, { name: string; ts: number }>>();
	/** Last serialized list published per spec (message-driven frames go out
	 * only when the activity actually changed). */
	#lastLists = new Map<string, string>();
	#publish: PublishFn | null = null;
	#chatterTimer: ReturnType<typeof setInterval> | null = null;
	/** Pending trailing flush of the message-driven chatter updates. */
	#flushTimer: ReturnType<typeof setTimeout> | null = null;

	/** The publisher frames go out through (the first `acquire` wins; every
	 * widget hub publishes to the same dashboard topic). */
	#publisher(): PublishFn | null {
		return this.#publish;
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
		this.#publishChatters(spec, []);
		provider.stop();
	}

	startedChannels(): string[] {
		return [...this.#providers.keys()];
	}

	/** Rolling history (newest first) per channel plus transport state. */
	snapshot(): Record<string, ChatSnapshotEntry> {
		const out: Record<string, ChatSnapshotEntry> = {};
		for (const [spec, provider] of this.#providers)
			out[spec] = { ...provider.snapshot() };
		return out;
	}

	/** The raw chatter activity per started channel: `[username, lastMessageAt]`
	 * pairs, newest first (the chatters hub feeds these to the `widget.snapshot`
	 * warm start; widgets apply their own window). */
	chatterSnapshot(): Record<string, [string, number][]> {
		const out: Record<string, [string, number][]> = {};
		for (const spec of this.#providers.keys())
			out[spec] = this.recentChatters(spec, MAX_CHATTER_WINDOW_MINUTES);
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

	/** The chatters active within `windowMinutes`, newest message first:
	 * `[username, lastMessageAt]` pairs with the username in its original
	 * casing. Entries are never pruned at the query cutoff — widgets may count
	 * over different windows; only the generous absolute cap drops them. */
	recentChatters(spec: string, windowMinutes: number): [string, number][] {
		const users = this.#chatters.get(spec);
		if (!users) return [];
		const now = Date.now();
		const cutoff = now - windowMinutes * 60_000;
		const cap = now - MAX_CHATTER_WINDOW_MINUTES * 60_000;
		const active: [string, number][] = [];
		for (const [key, chatter] of users) {
			if (chatter.ts < cap) users.delete(key);
			else if (chatter.ts >= cutoff) active.push([chatter.name, chatter.ts]);
		}
		return active.sort((a, b) => b[1] - a[1]);
	}

	/** Publish the raw chatter activity of one spec (the single source of
	 * truth both chatter widgets fold; each applies its own window). */
	#publishChatters(spec: string, list: [string, number][]): void {
		this.#publisher()?.(
			eventFrame("chat.chatters", { channel: spec, list }),
		);
	}

	/** Publish the current activity for every started spec whose list changed
	 * (message-driven; the periodic tick publishes unconditionally). */
	#publishChatterUpdates(): void {
		for (const spec of this.#providers.keys()) {
			const list = this.recentChatters(spec, MAX_CHATTER_WINDOW_MINUTES);
			if (this.#lastLists.get(spec) === JSON.stringify(list)) continue;
			this.#lastLists.set(spec, JSON.stringify(list));
			this.#publishChatters(spec, list);
		}
	}

	/** Publish every started spec's activity unconditionally so quiet channels
	 * still tick (widgets age entries out of their windows on receipt). */
	#publishChatterTick(): void {
		for (const spec of this.#providers.keys()) {
			const list = this.recentChatters(spec, MAX_CHATTER_WINDOW_MINUTES);
			this.#lastLists.set(spec, JSON.stringify(list));
			this.#publishChatters(spec, list);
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
		this.#lastLists.clear();
		this.#publish = null;
	}
}

/** The process-wide provider registry (one connection per channel spec). */
export const channelProviders = new ChannelProviderRegistry();