/*
 * chatters widget — config parameters, shared by the backend hub (spec
 * computation) and the frontend editor. Pure: no package imports.
 */
import {
	channelSpecsFromConfig,
	chatterSeriesSamples,
	legacyChannelFields,
	parseChatterWindow,
	parseSeriesHours,
} from "@shared/channel_providers/config";

/** The chatters widget's configurable parameters: one hidden channel entry
 * per platform, then the active window (minutes — how long after their last
 * message a chatter still counts as active) and the chart history length
 * (`seriesCap`, hours — one per-minute sample per minute of it). */
export const CHATTERS_CONFIG_FIELDS = [
	...legacyChannelFields(),
	"chatterWindow",
	"seriesCap",
] as const;

/** The widget's active-chatter window in minutes (invalid → default). */
export function chatterWindowMinutesFromConfig(
	config: Record<string, string> | undefined,
): number {
	return parseChatterWindow(config?.chatterWindow);
}

/** The chart history length in hours (invalid → default). */
export function chattersSeriesHoursFromConfig(
	config: Record<string, string> | undefined,
): number {
	return parseSeriesHours(config?.seriesCap);
}

/** The per-minute sample count of the widget's history length. */
export function chattersSeriesCapFromConfig(
	config: Record<string, string> | undefined,
): number {
	return chatterSeriesSamples(chattersSeriesHoursFromConfig(config));
}

/** The hub specs from one widget's config: one `<platform>:<channel>` per
 * filled platform channel. */
export function chattersSpecsFromConfig(
	config: Record<string, string> | undefined,
): (string | null)[] {
	return channelSpecsFromConfig(config);
}
