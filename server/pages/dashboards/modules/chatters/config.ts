/*
 * chatters widget — config parameters, shared by the backend hub (spec
 * computation) and the frontend editor. Pure: no package imports.
 */
import {
    CHANNEL_PLATFORMS,
    type ChannelPlatform,
    channelSpecFor,
    chatterSeriesSamples,
    parseChatterSeriesHours,
    parseChatterWindow,
} from "@shared/channel_providers/config";

/** The chatters widget's configurable parameters: one channel per platform,
 * then the active window (minutes — how long after their last message a
 * chatter still counts as active) and the chart history length (`seriesCap`,
 * hours — one per-minute sample per minute of it, like the stats widget's
 * series cap). */
export const CHATTERS_CONFIG_FIELDS = [
    // Legacy per-platform channel entries: the widget's channels come from
    // the project's global channel definitions now; kept as hidden fields so
    // stored configs round-trip through validation unchanged.
    ...CHANNEL_PLATFORMS.map((platform) => ({
        name: platform,
        type: "hidden" as const,
    })),
    "chatterWindow",
    "seriesCap",
] as const;

export type { ChannelPlatform as ChattersPlatform };
export { CHANNEL_PLATFORMS as CHATTERS_PLATFORMS };

/** The widget's active-chatter window in minutes (invalid → default). */
export function chatterWindowMinutesFromConfig(
    config: Record<string, string> | undefined,
): number {
    return parseChatterWindow(config?.chatterWindow);
}

/** The chart history length in hours (invalid → default), same contract as
 * the stats widget's series cap. */
export function chattersSeriesHoursFromConfig(
    config: Record<string, string> | undefined,
): number {
    return parseChatterSeriesHours(config?.seriesCap);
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
    return CHANNEL_PLATFORMS.map((platform) =>
        channelSpecFor(platform, config?.[platform]),
    );
}
