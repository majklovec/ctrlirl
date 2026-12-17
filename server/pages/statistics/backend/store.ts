/*
 * The statistics store — the page's read/write core. One instance built at
 * page init (see index.ts): it owns the recorder (writes + stream
 * lifecycle), the viewer poll loop per tracked channel spec and the
 * chat-message subscription that persists messages through the shared
 * provider registry. Every query goes through the stats repository — no
 * SQL lives here.
 *
 * The tracked channel set is the project's global channel definitions —
 * routes call `sync` with the specs of the requesting project, starting a
 * viewer stats poll (the platforms with viewer counts) and attaching the
 * channel's chat provider for newly added specs and releasing removed ones.
 */
import {
	parseChannelSpec,
	STATS_PLATFORMS,
} from "@shared/channel_providers/config";

/** A platform the viewer pollers cover (`STATS_PLATFORMS` narrows the shared
 * chat-platform union). */
type StatsPlatform = (typeof STATS_PLATFORMS)[number];

import {
	type ChatMessageListener,
	channelProviders,
} from "@shared/channel_providers/registry";
import type { PublishFn } from "@shared/channel_providers/types";
import { logger } from "@shared/logger";
import { fetchPlatformStats } from "@shared/stats/index";
import type { StatsRecorder } from "../../../core/stats/recorder";
import type {
	CalendarDay,
	CalendarWeek,
	ChatterPoint,
	MessageRatePoint,
	SankeyData,
	StatsRange,
	StreamSummaryCardValues,
	StreamSummaryRow,
	ViewerPoint,
} from "../../../core/stats/repository";

/** Viewer poll period — the same cadence as the dashboards stats hub. */
export const STATS_POLL_MS = 30_000;
/** messageRate bucket (the API contract buckets message rates per second). */
export const MESSAGE_RATE_BUCKET_MS = 1_000;
/** activeChatter bucket (per the API contract, per minute). */
export const CHATTER_BUCKET_MS = 60_000;

/** The §5 payload of GET /api/statistics. */
export interface StatisticsPayload {
	cards: StreamSummaryCardValues;
	viewers: ViewerPoint[];
	chatters: ChatterPoint[];
	messageRate: MessageRatePoint[];
	summary: StreamSummaryRow[];
	sankey: SankeyData;
}

/** The §6.2 payload of GET /api/statistics/calendar. Days without streams
 * are omitted; weeks with fewer than 4 streamed days are omitted. */
export interface CalendarPayload {
	year: number;
	days: CalendarDay[];
	weeks: CalendarWeek[];
}

const EMPTY_CARDS: StreamSummaryCardValues = {
	currentViewers: 0,
	totalMessages: 0,
	activeChatters: 0,
	streamHours: 0,
};

const EMPTY_PAYLOAD: StatisticsPayload = {
	cards: EMPTY_CARDS,
	viewers: [],
	chatters: [],
	messageRate: [],
	summary: [],
	sankey: { nodes: [], links: [] },
};

const EMPTY_CALENDAR: CalendarPayload = {
	year: new Date().getFullYear(),
	days: [],
	weeks: [],
};

/** Valid channel spec (any chat platform; only STATS_PLATFORMS poll viewers). */
function validSpec(spec: string): boolean {
	return parseChannelSpec(spec) !== null;
}

export function createStatisticsStore({
	publish,
}: {
	/** Frame sink for the attached chat providers (they publish to it). */
	publish: PublishFn;
}) {
	/** null in --no-auth mode (no database): reads/writes degrade to empty. */
	let recorder: StatsRecorder | null = null;
	/** The tracked channel specs (viewer poll + provider attach) — the
	 * project's channel definitions, resynced on every request. */
	const specs = new Map<string, ReturnType<typeof setInterval> | null>();
	let unsubscribe: (() => void) | null = null;

	function setRecorder(next: StatsRecorder | null): void {
		recorder = next;
		if (!next) return;
		// Boot maintenance: drop viewer samples past the retention window.
		next.pruneOldSamples();
		if (!unsubscribe) {
			const listener: ChatMessageListener = (spec, line) => {
				if (specs.has(spec)) recorder?.recordMessage(spec, line);
			};
			unsubscribe = channelProviders.onMessage(listener);
		}
	}

	/** Release one tracked spec: poll timer + provider attach. */
	function untrack(spec: string): void {
		const timer = specs.get(spec);
		if (timer !== undefined && timer !== null) clearInterval(timer);
		specs.delete(spec);
		channelProviders.release([spec]);
	}

	/** Resync the tracked set to the given specs (the project's channel
	 * definitions as `<platform>:<channel>` strings): added specs keep a
	 * chat provider + (where the platform has viewer counts) a viewer poll
	 * attached; dropped ones are released. Idempotent per spec. */
	function sync(channelIds: Iterable<string>): void {
		const wanted = new Set([...channelIds].filter((spec) => validSpec(spec)));
		for (const spec of [...specs.keys()]) if (!wanted.has(spec)) untrack(spec);
		for (const spec of wanted) {
			if (specs.has(spec)) continue;
			specs.set(spec, null);
			channelProviders.acquire([spec], publish);
			const parts = parseChannelSpec(spec, STATS_PLATFORMS);
			if (!parts) continue; // e.g. tiktok: chat-only, no viewer counts
			void poll(spec, parts.platform, parts.channel);
			specs.set(
				spec,
				setInterval(
					() => void poll(spec, parts.platform, parts.channel),
					STATS_POLL_MS,
				),
			);
		}
	}

	async function poll(
		spec: string,
		platform: StatsPlatform,
		channel: string,
	): Promise<void> {
		if (!recorder || !specs.has(spec)) return;
		try {
			const sample = await fetchPlatformStats(platform, channel);
			if (!specs.has(spec) || !recorder) return;
			recorder.recordViewers(spec, {
				isLive: sample.isLive,
				viewers: sample.viewers ?? 0,
			});
		} catch (err: unknown) {
			logger.warn(
				{ spec, err: err instanceof Error ? err : undefined },
				"Statistics poll failed",
			);
		}
	}

	/** Release everything (server shutdown). */
	function destroy(): void {
		for (const spec of [...specs.keys()]) untrack(spec);
		specs.clear();
		unsubscribe?.();
		unsubscribe = null;
	}

	/** The §5 payload for one range over the given channels. */
	function payload(
		channels: readonly string[],
		range: StatsRange,
	): StatisticsPayload {
		const repo = recorder?.repository ?? null;
		if (!repo || !channels.length) return EMPTY_PAYLOAD;
		return {
			cards: repo.summaryCards(channels, range),
			viewers: repo.viewerSeries(channels, range),
			chatters: repo.activeChatterSeries(channels, range, CHATTER_BUCKET_MS),
			messageRate: repo.messageRateSeries(
				channels,
				range,
				MESSAGE_RATE_BUCKET_MS,
			),
			summary: repo.streamSummary(channels, range),
			sankey: repo.sankeyData(channels, range),
		};
	}

	/** The §6.2 calendar payload: the whole local calendar year up to now
	 * (one range spans every day the grid can show). */
	function calendarPayload(
		channels: readonly string[],
		year: number,
	): CalendarPayload {
		const repo = recorder?.repository ?? null;
		if (!repo || !channels.length) return { ...EMPTY_CALENDAR, year };
		const start = new Date(year, 0, 1);
		const end = new Date(year + 1, 0, 1);
		const range: StatsRange = {
			from: start.getTime(),
			to: Math.min(end.getTime(), Date.now()),
		};
		return {
			year,
			days: repo.dailyStreamHours(channels, range),
			weeks: repo.weekCompletion(channels, range),
		};
	}

	return {
		setRecorder,
		sync,
		tracked: () => [...specs.keys()],
		destroy,
		payload,
		calendarPayload,
	};
}

export type StatisticsStore = ReturnType<typeof createStatisticsStore>;
