/*
 * chatters backend — the server-side hub for the active-chatters graph.
 * Each widget config lists a channel per platform (`youtube`, `twitch`,
 * `tiktok`, `kick`); every filled channel becomes a spec `<platform>:<channel>`
 * the hub holds in the shared provider registry (shared/channel_providers) —
 * one connection per channel across all widget hubs and overlay viewers.
 * The registry tracks each user's last message per channel and publishes raw
 * `chat.chatters` activity lists; each widget applies its own `chatterWindow`
 * config when counting, so widgets on different windows never fight over one
 * global count.
 */

import { DEFAULT_CHATTER_SERIES_CAP } from "../../../../../shared/channel_providers/config";
import {
	type ChatterHistorySample,
	channelProviders,
} from "../../../../../shared/channel_providers/registry";
import {
	CHATTERS_CONFIG_FIELDS,
	chattersSeriesCapFromConfig,
	chattersSpecsFromConfig,
} from "./config";

/** One channel's warm-start entry: the raw chatter activity list (newest
 * message first) the registry tracks over its maximum window, plus the
 * per-minute history samples so a refreshed dashboard rebuilds its chart. */
export type ChattersSnapshot = Record<
	string,
	{ list: [string, number][]; history: ChatterHistorySample[] }
>;

/**
 * State manager for the chatters widget's channels: refcounts the configured
 * specs in the shared registry.
 */
export class ChattersChannelManager {
	#publish: (msg: string) => void;
	/** Specs this hub currently holds in the registry. */
	#held = new Set<string>();

	constructor(publish: (msg: string) => void) {
		this.#publish = publish;
	}

	sync(
		specs: Set<string>,
		configs: readonly (Record<string, string> | undefined)[] = [],
	): void {
		const needed = new Set(
			[...specs].filter((spec): spec is string => spec !== null && spec !== ""),
		);
		// The registry keeps the maximum history any widget asks for (same
		// contract as the stats hub), so widgets over different caps never
		// fight over one global history size.
		channelProviders.setChatterSeriesCap(
			configs.reduce(
				(cap, config) => Math.max(cap, chattersSeriesCapFromConfig(config)),
				DEFAULT_CHATTER_SERIES_CAP,
			),
		);
		for (const spec of needed)
			if (!this.#held.has(spec))
				channelProviders.acquire([spec], this.#publish);
		for (const spec of this.#held)
			if (!needed.has(spec)) channelProviders.release([spec]);
		this.#held = needed;
	}

	startedChannels(): string[] {
		return [...this.#held];
	}

	/** Raw chatter activity plus per-minute history per held channel
	 * (`widget.snapshot` warm start). */
	snapshot(): ChattersSnapshot {
		const all = channelProviders.chatterSnapshot();
		const history = channelProviders.chatterHistorySnapshot();
		const out: ChattersSnapshot = {};
		for (const spec of this.#held)
			out[spec] = { list: all[spec] ?? [], history: history[spec] ?? [] };
		return out;
	}

	destroy(): void {
		for (const spec of [...this.#held]) channelProviders.release([spec]);
		this.#held.clear();
	}
}

/** Widget registration (the backend registry's hub wiring); the core reaches
 * this module only through it, no per-module imports in the core. */
export default {
	id: "chatters",
	kind: "widget" as const,
	title: "Chatters",
	hub: {
		widgetType: "chatters",
		snapshotKey: "chatters",
		defaultSize: { w: 3, h: 2 },
		configFields: CHATTERS_CONFIG_FIELDS,
		channelSpec: chattersSpecsFromConfig,
		create: (publish: (msg: string) => void): ChattersChannelManager =>
			new ChattersChannelManager(publish),
	},
};
