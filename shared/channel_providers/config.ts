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

/** The platforms whose viewer counts the stats fetchers cover. */
export const STATS_PLATFORMS = ["youtube", "twitch", "kick"] as const;

/** The spec of a platform and a handle, both taken as given. */
export const channelSpec = (platform: string, channel: string): string =>
	`${platform}:${channel}`;

/** The spec of a channel definition, taken as given. */
export const definitionSpec = (def: {
	platform: string;
	channel: string;
}): string => channelSpec(def.platform, def.channel);

/** Normalize one channel value per platform (YouTube keeps its case —
 * handles like `@Creator` are case-sensitive there; the rest lowercase). */
function normalizeChannel(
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
	return channel ? channelSpec(platform, channel) : null;
}

/** The legacy per-platform channel config entries: a widget's channels come
 * from the project's global channel definitions now, so the config form no
 * longer shows them — kept as hidden fields so stored configs round-trip
 * through validation unchanged. */
export const legacyChannelFields = (
	platforms: readonly ChannelPlatform[] = CHANNEL_PLATFORMS,
): readonly { readonly name: string; readonly type: "hidden" }[] =>
	platforms.map((platform) => ({ name: platform, type: "hidden" as const }));

/** The hub specs from one widget's config: one `<platform>:<channel>` per
 * filled platform channel (an empty platform contributes `null`, so the widget
 * can merge with other widgets that fill the same channel). */
export function channelSpecsFromConfig(
	config: Record<string, string> | undefined,
	platforms: readonly ChannelPlatform[] = CHANNEL_PLATFORMS,
): (string | null)[] {
	return platforms.map((platform) =>
		channelSpecFor(platform, config?.[platform]),
	);
}

/** One project-global channel definition (a row of the `project_channels`
 * table): a platform plus its handle. */
interface ChannelDefinition {
	platform: ChannelPlatform;
	channel: string;
}

/** Hard maximum number of channel definitions one project may hold. */
export const MAX_PROJECT_CHANNELS = 16;

/** Validate and normalize an inbound channel-definition list (parsed JSON
 * body from the project page): platforms must be known, handles must be
 * non-empty after trimming (normalized per platform), duplicates drop, and
 * the list is capped at `MAX_PROJECT_CHANNELS`. Throws on a malformed
 * payload or an unusable row. */
export function parseChannelDefinitions(raw: unknown): ChannelDefinition[] {
	if (!Array.isArray(raw))
		throw new Error("channels must be an array of {platform, channel}");
	const out: ChannelDefinition[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (typeof item !== "object" || item === null)
			throw new Error("each channel must be an object");
		const { platform, channel } = item as {
			platform?: unknown;
			channel?: unknown;
		};
		if (
			typeof platform !== "string" ||
			!(CHANNEL_PLATFORMS as readonly string[]).includes(platform)
		)
			throw new Error(`unknown platform: ${String(platform)}`);
		if (typeof channel !== "string" || channel.trim() === "")
			throw new Error("channel handle is required");
		const def: ChannelDefinition = {
			platform: platform as ChannelPlatform,
			channel: normalizeChannel(platform as ChannelPlatform, channel),
		};
		const spec = channelSpecFor(def.platform, def.channel);
		if (!spec || seen.has(spec)) continue;
		seen.add(spec);
		out.push(def);
		if (out.length >= MAX_PROJECT_CHANNELS) break;
	}
	return out;
}

/** The deduped `<platform>:<channel>` specs of a loose channel-definition
 * list (as pushed to the frontend over the `project.channels` frame): rows
 * with a non-string platform or an empty handle drop out. */
export function definitionSpecs(
	defs: readonly { platform: string; channel: string }[],
): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const def of defs) {
		const platform = typeof def?.platform === "string" ? def.platform : "";
		const handle = typeof def?.channel === "string" ? def.channel.trim() : "";
		if (!platform || !handle) continue;
		const spec = channelSpec(platform, handle);
		if (seen.has(spec)) continue;
		seen.add(spec);
		out.push(spec);
	}
	return out;
}

/** Default and hard maximum active-chatter window (minutes). */
export const DEFAULT_CHATTER_WINDOW_MINUTES = 30;
export const MAX_CHATTER_WINDOW_MINUTES = 24 * 60;

/** Minutes in one hour — the unit every history window is configured in. */
export const MINUTES_PER_HOUR = 60;

/** Default and hard maximum chart-history length both channel widgets
 * configure (`seriesCap`, in HOURS): the registry keeps one raw activity list
 * per minute per channel, so a widget asking for N hours needs N × 60 of
 * them. One week is the ceiling. */
export const DEFAULT_SERIES_HOURS = 1;
export const MAX_SERIES_HOURS = 168;

/** Per-minute samples the registry keeps for warm starts: the configured
 * history length (hours) as a sample count, so a refreshed dashboard rebuilds
 * its chart instead of starting empty (the hub trims to the maximum any of
 * its widgets asks for). */
export const DEFAULT_CHATTER_SERIES_CAP =
	DEFAULT_SERIES_HOURS * MINUTES_PER_HOUR;
export const MAX_CHATTER_SERIES_CAP = MAX_SERIES_HOURS * MINUTES_PER_HOUR;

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

/** A widget's chart-history length in hours, validated from its `seriesCap`
 * config. Non-integer, non-positive or absurd values fall back to the
 * default. */
export function parseSeriesHours(value: string | undefined): number {
	const trimmed = (value ?? "").trim();
	if (!trimmed) return DEFAULT_SERIES_HOURS;
	const hours = Number(trimmed);
	if (!Number.isInteger(hours) || hours < 1 || hours > MAX_SERIES_HOURS)
		return DEFAULT_SERIES_HOURS;
	return hours;
}

/** The per-minute sample count of a history length in hours (bounded by the
 * registry's hard sample cap). */
export function chatterSeriesSamples(hours: number): number {
	return Math.min(
		MAX_CHATTER_SERIES_CAP,
		Math.max(MINUTES_PER_HOUR, Math.floor(hours) * MINUTES_PER_HOUR),
	);
}

/** Split a spec into its platform and channel halves, restricted to
 * `platforms` (`null` on a bad spec or an unlisted platform). */
export function parseChannelSpec<T extends ChannelPlatform = ChannelPlatform>(
	spec: string,
	platforms?: readonly T[],
): { platform: T; channel: string } | null {
	const allowed = platforms ?? CHANNEL_PLATFORMS;
	const separator = spec.indexOf(":");
	if (separator <= 0 || separator === spec.length - 1) return null;
	const platform = spec.slice(0, separator);
	if (!(allowed as readonly string[]).includes(platform)) return null;
	return {
		platform: platform as T,
		channel: spec.slice(separator + 1).trim(),
	};
}
