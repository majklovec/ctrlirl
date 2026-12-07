/*
 * chatters widget — config parameters, shared by the backend hub (spec
 * computation) and the frontend editor. Pure: no package imports.
 */
import {
	CHANNEL_PLATFORMS,
	type ChannelPlatform,
	channelSpecFor,
	parseChatterWindow,
} from "../../../../../shared/channel_providers/config";

/** The chatters widget's configurable parameters: one channel per platform,
 * then the active window (minutes — how long after their last message a
 * chatter still counts as active). */
export const CHATTERS_CONFIG_FIELDS = [
	...CHANNEL_PLATFORMS,
	"chatterWindow",
] as const;

export { CHANNEL_PLATFORMS as CHATTERS_PLATFORMS };
export type { ChannelPlatform as ChattersPlatform };

/** The widget's active-chatter window in minutes (invalid → default). */
export function chatterWindowMinutesFromConfig(
	config: Record<string, string> | undefined,
): number {
	return parseChatterWindow(config?.chatterWindow);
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