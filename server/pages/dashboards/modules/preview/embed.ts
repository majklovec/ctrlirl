/*
 * Preview widget — the per-platform embed player URL. Pure: no package
 * imports, safe for both the browser bundle and tests.
 */
import type { ChannelPlatform } from "../../../../../shared/channel_providers/config";

/** The player origin a platform embeds from (Twitch checks `parent`). */
export const EMBED_PARENT_FALLBACK = "localhost";

/** The embed-player URL for one channel spec, or `null` when the platform's
 * embed player cannot take the stored channel value:
 *   - twitch/kick: plain channel name — always embeddable;
 *   - youtube: a permanent channel id (`UC…`, embedded as the channel's live
 *     player) or an 11-char video id — an `@handle` cannot be embedded;
 *   - tiktok: a numeric post id (the TikTok embed player takes post ids, not
 *     handles).
 * The stream plays muted so browsers honour the autoplay request. */
export function previewEmbedUrl(
    platform: ChannelPlatform | string,
    channel: string,
    parent: string = EMBED_PARENT_FALLBACK,
): string | null {
    const ch = channel.trim();
    if (!ch) return null;
    switch (platform) {
        case "twitch":
            return `https://player.twitch.tv/?channel=${encodeURIComponent(
                ch,
            )}&parent=${encodeURIComponent(parent)}&autoplay=true&muted=true`;
        case "kick":
            return `https://player.kick.com/${encodeURIComponent(ch)}?autoplay=true&muted=true&allowfullscreen=false`;
        case "youtube":
            // The live_stream endpoint follows whatever the channel streams now;
            // it needs the permanent channel id, not the @handle.
            if (/^UC[\w-]{22}$/.test(ch))
                return `https://www.youtube.com/embed/live_stream?channel=${ch}&autoplay=1&mute=1`;
            if (/^[A-Za-z0-9_-]{11}$/.test(ch))
                return `https://www.youtube-nocookie.com/embed/${ch}?autoplay=1&mute=1`;
            return null;
        case "tiktok":
            return /^\d{10,24}$/.test(ch)
                ? `https://www.tiktok.com/player/v1/${ch}?autoplay=1&muted=1`
                : null;
    }
    return null;
}
