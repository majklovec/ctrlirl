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

/** The `<platform>:<channel>` spec a `<platform>.chat` wire frame carries:
 * the event names the platform, the payload only the channel — and YouTube
 * keeps its handle case while the other platforms lowercase (the same rule
 * `channelSpecFor` applies to config values). `null` for events that are not
 * chat frames. */
export function lastChattersSpecFromEvent(
	event: string,
	channel: string,
): string | null {
	const separator = event.indexOf(".");
	if (separator <= 0 || !event.endsWith(".chat")) return null;
	const platform = event.slice(0, separator);
	if (!(CHANNEL_PLATFORMS as readonly string[]).includes(platform))
		return null;
	return channelSpecFor(
		platform as ChannelPlatform,
		channel,
	);
}