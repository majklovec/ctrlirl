import type { ChannelPlatform } from "../channel_providers/config";
import { fetchKickStats } from "../channel_providers/kick/provider";
import { fetchTwitchStats } from "../channel_providers/twitch/provider";
import type { PlatformStats } from "./types";
import { fetchYoutubeStats } from "../channel_providers/youtube/provider";

/** Dispatch one stats poll to its platform-specific fetcher (the fetchers
 * live in the per-platform provider files — one provider per platform). */
export function fetchPlatformStats(
	platform: ChannelPlatform,
	channel: string,
): Promise<PlatformStats> {
	switch (platform) {
		case "kick":
			return fetchKickStats(channel);
		case "twitch":
			return fetchTwitchStats(channel);
		case "youtube":
			return fetchYoutubeStats(channel);
		default:
			throw new Error(
				`Unsupported stats platform: ${String(platform)}`,
			);
	}
}