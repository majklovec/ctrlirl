/*
 * Shared channel configuration — the `<platform>:<channel>` spec vocabulary
 * every channel widget (chat, chatters, stats) speaks. Pure: no package
 * imports, safe for both the backend hubs and the frontend bundles.
 */

/** The platforms a channel spec may name (chat covers TikTok too). */
export const CHANNEL_PLATFORMS = [
	"youtube",
	"twitch",
	"tiktok",
	"kick",
] as const;
export type ChannelPlatform = (typeof CHANNEL_PLATFORMS)[number];

/** The platform whose viewer-count stats the stats fetchers cover. */
export const STATS_PLATFORMS: readonly ChannelPlatform[] = [
	"youtube",
	"twitch",
	"kick",
];

/** Normalize one channel value per platform (YouTube keeps its case —
 * handles like `@Creator` are case-sensitive there; the rest lowercase). */
export function normalizeChannel(
	platform: ChannelPlatform,
	value: string | undefined,
): string {
	const channel = (value ?? "").trim();
	return platform === "youtube" ? channel : channel.toLowerCase();
}

/** The hub spec for one platform channel (`null` when the channel is empty). */
export function channelSpecFor(
	platform: ChannelPlatform,
	value: string | undefined,
): string | null {
	const channel = normalizeChannel(platform, value);
	return channel ? `${platform}:${channel}` : null;
}

/** Default and hard maximum active-chatter window (minutes). */
export const DEFAULT_CHATTER_WINDOW_MINUTES = 30;
export const MAX_CHATTER_WINDOW_MINUTES = 24 * 60;

/** Per-minute rolling chatter-history size the registry keeps for warm
 * starts (~4 h): one raw activity list per minute per channel, so a refreshed
 * dashboard rebuilds its chart instead of starting empty. */
export const CHATTER_HISTORY_SAMPLES = 240;

/** An active-chatter window in minutes, validated from a config value: how
 * long after their last message a chatter still counts as active.
 * Non-numeric, non-positive or absurd values fall back to the default. */
export function parseChatterWindow(value: string | undefined): number {
	const trimmed = (value ?? "").trim();
	if (!trimmed) return DEFAULT_CHATTER_WINDOW_MINUTES;
	const minutes = Number(trimmed);
	if (
		!Number.isFinite(minutes) ||
		minutes < 1 ||
		minutes > MAX_CHATTER_WINDOW_MINUTES
	)
		return DEFAULT_CHATTER_WINDOW_MINUTES;
	return minutes;
}

/** Split a spec into its platform and channel halves (`null` on a bad spec). */
export function parseChannelSpec(
	spec: string,
	platforms: readonly ChannelPlatform[] = CHANNEL_PLATFORMS,
): { platform: ChannelPlatform; channel: string } | null {
	const separator = spec.indexOf(":");
	if (separator <= 0 || separator === spec.length - 1) return null;
	const platform = spec.slice(0, separator);
	if (!(platforms as readonly string[]).includes(platform)) return null;
	return {
		platform: platform as ChannelPlatform,
		channel: spec.slice(separator + 1).trim(),
	};
}
