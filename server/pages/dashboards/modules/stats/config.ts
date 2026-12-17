import {
	channelSpecsFromConfig,
	DEFAULT_SERIES_HOURS,
	legacyChannelFields,
	MAX_SERIES_HOURS,
	MINUTES_PER_HOUR,
	parseChannelSpec,
	parseSeriesHours,
	STATS_PLATFORMS,
} from "@shared/channel_providers/config";

// The platform vocabulary and the chart-history bounds both hub and widget
// configure come from the shared channel layer; this module only adds its own
// polling cadence.
export { DEFAULT_SERIES_HOURS, MAX_SERIES_HOURS, STATS_PLATFORMS };
export type StatsPlatform = (typeof STATS_PLATFORMS)[number];

/** The cadence the hub samples on (one series sample per poll). */
export const STATS_POLL_MS = 30_000;
/** How many hub samples cover one minute of history. */
export const STATS_SAMPLES_PER_MINUTE = 60_000 / STATS_POLL_MS;

/** The legacy per-platform channel entries, kept as hidden fields (the
 * widget's channels come from the project's global channel definitions
 * now; the hidden entries keep stored configs round-tripping). */
export const STATS_CONFIG_FIELDS = legacyChannelFields(STATS_PLATFORMS);
export const STATS_EDITOR_FIELDS = [
	...STATS_CONFIG_FIELDS,
	"seriesCap",
] as const;

/** The chart-history length in hours a Stats widget keeps, validated from
 * its `seriesCap` config (a time span, not a sample count). Non-integer,
 * non-positive or absurd values fall back to the default. */
export function statsSeriesHoursFromConfig(
	config: Record<string, string> | undefined,
): number {
	return parseSeriesHours(config?.seriesCap);
}

/** The sample-count equivalent of a history length in hours. */
export function statsSeriesSamples(hours: number): number {
	return hours * MINUTES_PER_HOUR * STATS_SAMPLES_PER_MINUTE;
}

/** Hub specs are `<platform>:<channel>`. */
export function statsSpecsFromConfig(
	config: Record<string, string> | undefined,
): (string | null)[] {
	return channelSpecsFromConfig(config, STATS_PLATFORMS);
}

export function parseStatsSpec(
	spec: string,
): { platform: StatsPlatform; channel: string } | null {
	return parseChannelSpec(spec, STATS_PLATFORMS);
}
