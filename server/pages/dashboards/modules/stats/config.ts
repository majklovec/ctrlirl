import {
	channelSpecFor,
	parseChannelSpec,
} from "../../../../../shared/channel_providers/config";

/** Platform channel parameters shared by the stats editor and hub. */
export const STATS_PLATFORMS = ["youtube", "twitch", "kick"] as const;
export type StatsPlatform = (typeof STATS_PLATFORMS)[number];

/** The cadence the hub samples on (one series sample per poll). */
export const STATS_POLL_MS = 30_000;
/** How many hub samples cover one minute of history. */
export const STATS_SAMPLES_PER_MINUTE = 60_000 / STATS_POLL_MS;

/** Default and hard maximum chart-history length in minutes retained for
 * each channel (the `seriesCap` config is a time span, not a sample count). */
export const DEFAULT_SERIES_MINUTES = 60;
export const MAX_SERIES_MINUTES = 10_000;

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

/** The chart-history length in minutes a Stats widget keeps, validated from
 * its `seriesCap` config (a time span, not a sample count). Non-integer,
 * non-positive or absurd values fall back to the default. */
export function statsSeriesMinutesFromConfig(
	config: Record<string, string> | undefined,
): number {
	const value = (config?.seriesCap ?? "").trim();
	if (!value) return DEFAULT_SERIES_MINUTES;
	const minutes = Number(value);
	if (
		!Number.isInteger(minutes) ||
		minutes < 1 ||
		minutes > MAX_SERIES_MINUTES
	) {
		return DEFAULT_SERIES_MINUTES;
	}
	return minutes;
}

/** The sample-count equivalent of a minutes-based history length. */
export function statsSeriesSamples(minutes: number): number {
	return minutes * STATS_SAMPLES_PER_MINUTE;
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
