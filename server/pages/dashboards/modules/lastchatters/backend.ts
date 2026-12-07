/*
 * lastchatters backend — the server-side hub for the "last chatters" list.
 * Each widget config lists a channel per platform (`youtube`, `twitch`,
 * `tiktok`, `kick`); every filled channel becomes a spec `<platform>:<channel>`
 * the hub holds in the shared provider registry (shared/channel_providers) —
 * one connection per channel across all widget hubs and overlay viewers.
 * The list itself is folded client-side from the providers' `*.chat` frames
 * (which every dashboard viewer receives); this hub only keeps the channels
 * attached while a lastchatters widget references them.
 */

import { channelProviders } from "../../../../../shared/channel_providers/registry";
import {
	LASTCHATTERS_CONFIG_FIELDS,
	lastChattersSpecsFromConfig,
	lastChattersWindowMinutesFromConfig,
} from "./config";

/** One channel's warm-start entry: its chatters active within the window,
 * newest message first (`[username, lastMessageAt]` pairs). */
export type LastChattersSnapshot = Record<string, [string, number][]>;

/**
 * State manager for the lastchatters widget's channels: refcounts the
 * configured specs in the shared registry. The list itself is folded
 * client-side from the providers' `*.chat` frames; the snapshot only
 * warm-starts a freshly opened dashboard.
 */
export class LastChattersChannelManager {
	#publish: (msg: string) => void;
	/** Specs this hub currently holds in the registry. */
	#held = new Set<string>();
	/** The time window (minutes): the widest one any widget configures. */
	#windowMinutes = lastChattersWindowMinutesFromConfig(undefined);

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
		this.#windowMinutes = Math.max(
			...configs.map(lastChattersWindowMinutesFromConfig),
			lastChattersWindowMinutesFromConfig(undefined),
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

	/** Recent chatters per held channel (`widget.snapshot` feed). */
	snapshot(): LastChattersSnapshot {
		const out: LastChattersSnapshot = {};
		for (const spec of this.#held)
			out[spec] = channelProviders.recentChatters(spec, this.#windowMinutes);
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
	id: "lastchatters",
	kind: "widget" as const,
	title: "Last chatters",
	hub: {
		widgetType: "lastchatters",
		snapshotKey: "lastchatters",
		defaultSize: { w: 3, h: 3 },
		configFields: LASTCHATTERS_CONFIG_FIELDS,
		channelSpec: lastChattersSpecsFromConfig,
		create: (publish: (msg: string) => void): LastChattersChannelManager =>
			new LastChattersChannelManager(publish),
	},
};