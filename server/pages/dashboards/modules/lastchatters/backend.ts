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

import { MAX_CHATTER_WINDOW_MINUTES } from "../../../../../shared/channel_providers/config";
import {
	filledSpecs,
	HeldSpecs,
} from "../../../../../shared/channel_providers/held_specs";
import { channelProviders } from "../../../../../shared/channel_providers/registry";
import {
	LASTCHATTERS_CONFIG_FIELDS,
	lastChattersSpecsFromConfig,
} from "./config";

/** One channel's warm-start entry: its raw chatter activity (newest message
 * first, `[username, lastMessageAt]` pairs) over the registry's maximum
 * window; each widget filters by its own configured window. */
export type LastChattersSnapshot = Record<string, [string, number][]>;

/**
 * State manager for the lastchatters widget's channels: refcounts the
 * configured specs in the shared registry. The activity lists arrive via
 * `chat.chatters` frames; the snapshot only warm-starts a freshly opened
 * dashboard.
 */
export class LastChattersChannelManager {
	/** Specs this hub currently holds in the registry. */
	#held: HeldSpecs;

	constructor(publish: (msg: string) => void) {
		this.#held = new HeldSpecs(publish);
	}

	sync(specs: Set<string>): void {
		this.#held.hold(filledSpecs(specs));
	}

	startedChannels(): string[] {
		return this.#held.list();
	}

	/** Raw activity lists per held channel (`widget.snapshot` feed), over the
	 * registry's maximum window — the frontend re-filters per widget config. */
	snapshot(): LastChattersSnapshot {
		const out: LastChattersSnapshot = {};
		for (const spec of this.#held.list())
			out[spec] = channelProviders.recentChatters(
				spec,
				MAX_CHATTER_WINDOW_MINUTES,
			);
		return out;
	}

	destroy(): void {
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
