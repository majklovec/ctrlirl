import {
	channelSpecFor,
	MINUTES_PER_HOUR,
	parseChannelSpec,
} from "@shared/channel_providers/config";

/** Platform channel parameters shared by the stats editor and hub. */
export const STATS_PLATFORMS = ["youtube", "twitch", "kick"] as const;
export type StatsPlatform = (typeof STATS_PLATFORMS)[number];

/** The cadence the hub samples on (one series sample per poll). */
export const STATS_POLL_MS = 30_000;
/** How many hub samples cover one minute of history. */
export const STATS_SAMPLES_PER_MINUTE = 60_000 / STATS_POLL_MS;

/** Default and hard maximum chart-history length retained for each channel,
 * in hours (the `seriesCap` config is a time span, not a sample count): one
 * week is the ceiling. */
export const DEFAULT_SERIES_HOURS = 1;
export const MAX_SERIES_HOURS = 168;

/** The legacy per-platform channel entries, kept as hidden fields (the
 * widget's channels come from the project's global channel definitions
 * now; the hidden entries keep stored configs round-tripping). */
export const STATS_CONFIG_FIELDS = STATS_PLATFORMS.map((platform) => ({
	name: platform,
	type: "hidden" as const,
}));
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
	const value = (config?.seriesCap ?? "").trim();
	if (!value) return DEFAULT_SERIES_HOURS;
	const hours = Number(value);
	if (!Number.isInteger(hours) || hours < 1 || hours > MAX_SERIES_HOURS) {
		return DEFAULT_SERIES_HOURS;
	}
	return hours;
}

/** The sample-count equivalent of a history length in hours. */
export function statsSeriesSamples(hours: number): number {
	return hours * MINUTES_PER_HOUR * STATS_SAMPLES_PER_MINUTE;
}

/** Hub specs are `<platform>:<channel>`. */
export function statsSpecsFromConfig(
	config: Record<string, string> | undefined,
): (string | null)[] {
	return STATS_PLATFORMS.map((platform) =>
		channelSpecFor(platform, config?.[platform]),
	);
}

export function parseStatsSpec(
	spec: string,
): { platform: StatsPlatform; channel: string } | null {
	return parseChannelSpec(spec, STATS_PLATFORMS) as {
		platform: StatsPlatform;
		channel: string;
	} | null;
}
