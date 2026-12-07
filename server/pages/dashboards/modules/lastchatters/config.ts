/*
 * lastchatters widget — config parameters, shared by the backend hub (spec
 * computation) and the frontend editor. Pure: no package imports.
 */
import {
	CHANNEL_PLATFORMS,
	type ChannelPlatform,
	channelSpecFor,
	parseChatterWindow,
} from "../../../../../shared/channel_providers/config";

/** The lastchatters widget's configurable parameters: one channel per
 * platform, then the time window (minutes — chatters whose last message is
 * within it are listed). */
export const LASTCHATTERS_CONFIG_FIELDS = [
	...CHANNEL_PLATFORMS,
	"window",
] as const;

export { CHANNEL_PLATFORMS as LASTCHATTERS_PLATFORMS };
export type { ChannelPlatform as LastchattersPlatform };

/** The widget's time window in minutes (invalid → default). */
export function lastChattersWindowMinutesFromConfig(
	config: Record<string, string> | undefined,
): number {
	return parseChatterWindow(config?.window);
}

/** The hub specs from one widget's config: one `<platform>:<channel>` per
 * filled platform channel. */
export function lastChattersSpecsFromConfig(
	config: Record<string, string> | undefined,
): (string | null)[] {
	return CHANNEL_PLATFORMS.map((platform) =>
		channelSpecFor(platform, config?.[platform]),
	);
}