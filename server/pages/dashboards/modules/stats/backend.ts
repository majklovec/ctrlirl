/*
 * stats backend — one server-side hub for all configured YouTube, Twitch,
 * and Kick channel references. Each source is polled independently and
 * published as a platform-tagged `stats.update` event.
 */

import { fetchPlatformStats } from "../../../../../shared/stats";
import { logger } from "../../../../../shared/logger";
import {
	DEFAULT_SERIES_MINUTES,
	parseStatsSpec,
	STATS_CONFIG_FIELDS,
	STATS_POLL_MS,
	statsSeriesMinutesFromConfig,
	statsSeriesSamples,
	statsSpecsFromConfig,
} from "./config";
import {
	type ChannelSpecs,
	eventFrame,
	type PublishFn,
	type StatsLive,
	type StatsSample,
} from "./types";

export { STATS_CONFIG_FIELDS, statsSpecsFromConfig } from "./config";
export { STATS_POLL_MS };

const HUB_CONFIG_FIELDS = [
	...STATS_CONFIG_FIELDS,
	"seriesCap",
	"channel",
] as const;

/** Per-platform-channel latest stats sample for the merged hub snapshot. */
export type StatsSnapshot = Record<string, StatsLive | null>;

type StatsChannelState = {
	spec: string;
	platform: NonNullable<ReturnType<typeof parseStatsSpec>>["platform"];
	channel: string;
	stats: StatsLive | null;
	series: StatsSample[];
	polling: boolean;
	timer: ReturnType<typeof setInterval> | null;
};

export class StatsChannelManager {
	#channels = new Map<string, StatsChannelState>();
	#publish: PublishFn;
	/** How many samples the series keeps — the longest minutes-based
	 * `seriesCap` any widget configures, converted to the poll cadence. */
	#seriesSamples = statsSeriesSamples(DEFAULT_SERIES_MINUTES);

	constructor(publish: PublishFn) {
		this.#publish = publish;
	}

	start(spec: string): void {
		if (this.#channels.has(spec)) return;
		const parsed = parseStatsSpec(spec);
		if (!parsed) {
			logger.warn({ spec }, "Ignoring invalid channel spec");
			return;
		}
		const state: StatsChannelState = {
			spec,
			...parsed,
			stats: null,
			series: [],
			polling: false,
			timer: null,
		};
		this.#channels.set(spec, state);
		void this.#poll(state);
		state.timer = setInterval(() => void this.#poll(state), STATS_POLL_MS);
	}

	stop(spec: string): void {
		const state = this.#channels.get(spec);
		if (!state) return;
		if (state.timer) clearInterval(state.timer);
		this.#channels.delete(spec);
	}

	sync(
		specs: ChannelSpecs,
		configs: readonly (Record<string, string> | undefined)[] = [],
	): void {
		// Each widget's `seriesCap` is a minutes-based history length; the hub
		// keeps the longest one any widget asks for (same contract as the
		// chatters hub), converted from minutes to poll samples.
		this.#seriesSamples = statsSeriesSamples(
			configs.reduce(
				(minutes, config) =>
					Math.max(minutes, statsSeriesMinutesFromConfig(config)),
				DEFAULT_SERIES_MINUTES,
			),
		);
		for (const state of this.#channels.values()) {
			state.series = state.series.slice(-this.#seriesSamples);
		}
		for (const spec of specs) {
			if (spec && !this.#channels.has(spec)) this.start(spec);
		}
		for (const spec of [...this.#channels.keys()]) {
			if (!specs.has(spec)) this.stop(spec);
		}
	}

	startedChannels(): string[] {
		return [...this.#channels.keys()];
	}

	snapshot(): StatsSnapshot {
		const out: StatsSnapshot = {};
		for (const [spec, state] of this.#channels) out[spec] = state.stats;
		return out;
	}

	destroy(): void {
		for (const spec of this.startedChannels()) this.stop(spec);
	}

	async #poll(state: StatsChannelState): Promise<void> {
		if (state.polling) return;
		state.polling = true;
		try {
			const sample = await fetchPlatformStats(state.platform, state.channel);
			if (this.#channels.get(state.spec) !== state) return;
			const at = Date.now();
			state.series = [
				...state.series,
				{ t: at, v: sample.isLive ? (sample.viewers ?? 0) : 0 },
			].slice(-this.#seriesSamples);
			state.stats = {
				platform: state.platform,
				channel: state.channel,
				...sample,
				viewers: sample.isLive ? (sample.viewers ?? 0) : 0,
				at,
				series: [...state.series],
			};
			this.#publish(
				eventFrame("stats.update", {
					channel: state.spec,
					stats: state.stats,
				}),
			);
		} catch (err: unknown) {
			logger.warn(
				{
					spec: state.spec,
					err: err instanceof Error ? err : undefined,
					reason: err,
				},
				"Poll failed",
			);
		} finally {
			state.polling = false;
		}
	}
}

export default {
	id: "stats",
	kind: "widget" as const,
	title: "Stats",
	hub: {
		widgetType: "stats",
		snapshotKey: "stats",
		defaultSize: { w: 3, h: 3 },
		configFields: HUB_CONFIG_FIELDS,
		channelSpec: statsSpecsFromConfig,
		create: (publish: PublishFn): StatsChannelManager =>
			new StatsChannelManager(publish),
	},
};
