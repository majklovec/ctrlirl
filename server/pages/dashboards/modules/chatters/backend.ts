/*
 * chatters backend — the server-side hub for the active-chatters graph.
 * Each widget config lists a channel per platform (`youtube`, `twitch`,
 * `tiktok`, `kick`); every filled channel becomes a spec `<platform>:<channel>`
 * the hub holds in the shared provider registry (shared/channel_providers) —
 * one connection per channel across all widget hubs and overlay viewers.
 * The registry tracks each user's last message per channel and publishes
 * `chat.chatters` frames whenever a channel's active count (users whose last
 * message is within the `chatterWindow` config, minutes) changes; this hub
 * feeds it the widest window any chatters widget asks for.
 */

import { channelProviders } from "../../../../../shared/channel_providers/registry";
import {
	chatterWindowMinutesFromConfig,
	chattersSpecsFromConfig,
	CHATTERS_CONFIG_FIELDS,
} from "./config";

/**
 * State manager for the chatters widget's channels: refcounts the configured
 * specs in the shared registry and keeps the active-chatter window at the
 * widest value any of its widgets configures.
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
		// This holder's window request; the registry applies the widest one.
		channelProviders.setChatterWindow(
			"chatters",
			Math.max(
				...configs.map(chatterWindowMinutesFromConfig),
				chatterWindowMinutesFromConfig(undefined),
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

	/** Current active-chatter count per held channel (`widget.snapshot` feed). */
	snapshot(): Record<string, number> {
		const all = channelProviders.chatterSnapshot();
		const out: Record<string, number> = {};
		for (const spec of this.#held) out[spec] = all[spec] ?? 0;
		return out;
	}

	destroy(): void {
		for (const spec of [...this.#held]) channelProviders.release([spec]);
		this.#held.clear();
		channelProviders.clearChatterWindow("chatters");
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