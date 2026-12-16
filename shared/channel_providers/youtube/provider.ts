/**
 * YouTube chat provider — polls the creator's live chat on a fixed ~1 s
 * cadence (youtube-chat-next `fetchLivePage` + a raw `get_live_chat` call via
 * `fetchChatWithActions`), ignoring YouTube's suggested `timeoutMs` throttle
 * so messages land within about a second. The raw call also returns the
 * `actions` so moderation deletes (`markChatItemAsDeletedAction`) can be turned
 * into "banned" flags, since anonymous viewers never get the banned-user event. The config value carries no `@`; the poll adds it back for the
 * handle. Offline streams make the first fetch reject — treated like a
 * disconnect and retried with backoff. The live-page fetch is part of the
 * same failure budget as the polls: a single unparseable page (a consent
 * interstitial, a mid-stream 404) is retried with backoff instead of
 * forcing a reconnect, and only five consecutive failures (or a
 * ScrapeError, whose response shape no longer parses) restart the loop,
 * since the page may have changed (e.g. the stream ended).
 */

import { ChatProvider } from "@shared/channel_providers/base";
import type { ChatLive, PublishFn } from "@shared/channel_providers/types";
import {
    badgesByItemId,
    parseYtBadges,
} from "@shared/channel_providers/youtube/badges";
import { logger } from "@shared/logger";
import type { PlatformStats } from "@shared/stats/types";
import { sleep } from "@shared/util";
import { RateLimitError, ScrapeError } from "youtube-chat-next";
import { parseChatData } from "youtube-chat-next/dist/parser";
import { fetchLivePage } from "youtube-chat-next/dist/requests";
import type { ChatItem } from "youtube-chat-next/dist/types/data";
import type {
    Action,
    AuthorBadge,
    FetchOptions,
    GetLiveChatResponse,
} from "youtube-chat-next/dist/types/yt-response";

/** Fixed poll cadence in ms (see module docs: ignore the 10 s throttle). */
const POLL_INTERVAL_MS = 1_000;
/** Shared failure budget for live-page fetches and polls: give up the loop
 * and reconnect after this many consecutive failures. */
const MAX_FAILURES = 5;

/** Curated palette of distinct, readable chat colors. YouTube's live-chat API
 * sends no per-user color, so we derive one deterministically from the
 * username; the same name always gets the same color. */
const USER_COLORS = [
    "#ff7eb6",
    "#7ee8fa",
    "#ffd166",
    "#8aff80",
    "#c792ea",
    "#ff8a65",
    "#4fc3f7",
    "#aed581",
    "#ffb74d",
    "#ba68c8",
    "#4dd0e1",
    "#f06292",
    "#9ccc65",
    "#7986cb",
    "#ffca28",
    "#26a69a",
    "#e57373",
    "#64b5f6",
];

/** Stable username display color (a palette entry, hashed from the name). */
function userNameColor(username: string): string {
    let h = 0;
    for (let i = 0; i < username.length; i++)
        h = (h * 31 + username.charCodeAt(i)) | 0;
    return USER_COLORS[Math.abs(h) % USER_COLORS.length];
}

/** Map one chat ChatItem to the wire shape (text parts joined, emoji parts
 * rendered by their unicode/label). The `@` is dropped from the name (it is a
 * handle, not the display name YouTube shows in chat) and a stable color is
 * attached for the username display. `badges` are the raw role/membership
 * renderers for this message's id, mapped to wire badges. */
function asChatMessage(
    item: ChatItem,
    badges?: AuthorBadge[],
): ChatLive | null {
    const text = item.message
        .map((part) => {
            const p = part as {
                text?: string;
                emojiText?: string;
                isCustomEmoji?: boolean;
                url?: string;
            };
            // Plain text run.
            if (typeof p.text === "string") return p.text;
            // Global preset emojis carry the Unicode glyph in `emojiText`
            // (e.g. "🫡"), which renders natively as-is. Channel-specific
            // ("custom") emojis instead carry a picture in `url` — emit that
            // URL so the feed renders the actual image (as an inline emote)
            // rather than the bare `:name:` shortcut word.
            return p.isCustomEmoji && p.url ? p.url : (p.emojiText ?? "");
        })
        .join("");
    const username = item.author?.name?.replace(/^@/, "") || undefined;
    const out: ChatLive = {
        id: item.id,
        username,
        text,
        ts: item.timestamp.getTime(),
        color: username ? userNameColor(username) : undefined,
    };
    const ytBadges = parseYtBadges(badges);
    if (ytBadges) out.badges = ytBadges;
    return out;
}

/** One `get_live_chat` action. The library's `Action` only models
 * `addChatItemAction`; a moderation delete arrives as a sibling
 * `markChatItemAsDeletedAction` that `parseChatData` discards, so widen the
 * type here to read the deleted message's id. */
type ChatAction = Action & {
    markChatItemAsDeletedAction?: { targetItemId?: string };
};

/**
 * Fetch one chat page and also return the raw `actions`.
 *
 * Anonymous viewers never receive the moderator-only `liveChatUserBanned-
 * MessageRenderer`; a mod's ban (or a single-message removal) reaches them as
 * one `markChatItemAsDeletedAction` per affected message, which the library's
 * parser drops. Its HTTP client is not exported, so we issue the same
 * `get_live_chat` call ourselves — matching its headers, timeout, and rate-
 * limit handling — and return the actions so the deleted message ids can be
 * mapped back to history and marked banned.
 */
async function fetchChatWithActions(
    options: FetchOptions,
): Promise<[ChatItem[], string, ChatAction[]]> {
    const url = `https://www.youtube.com/youtubei/v1/live_chat/get_live_chat?key=${options.apiKey}`;
    const res = await fetch(url, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            // Browser-like identity, pinned locale, and EU consent opt-out —
            // mirrors the library's private client; without these YouTube
            // serves a different or consent-walled page.
            "User-Agent":
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            "Accept-Language": "en-US,en;q=0.9",
            Cookie: "SOCS=CAI",
        },
        body: JSON.stringify({
            context: {
                client: {
                    clientVersion: options.clientVersion,
                    clientName: "WEB",
                },
            },
            continuation: options.continuation,
        }),
        signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
        if (res.status === 429 || res.status === 403)
            throw new RateLimitError(
                res.status,
                parseRetryAfterMs(res.headers.get("retry-after")),
            );
        throw new Error(`youtube get_live_chat HTTP ${res.status}`);
    }
    const data = (await res.json()) as GetLiveChatResponse;
    const [items, continuation] = parseChatData(data);
    const actions = (data.continuationContents?.liveChatContinuation?.actions ??
        []) as ChatAction[];
    return [items, continuation, actions];
}

/** Parse a `Retry-After` header (delta-seconds or an HTTP-date) into ms. */
function parseRetryAfterMs(header: string | null): number | undefined {
    if (!header) return undefined;
    const seconds = Number(header);
    if (Number.isFinite(seconds)) {
        const ms = seconds * 1000;
        return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
    }
    const dateMs = Date.parse(header);
    if (Number.isNaN(dateMs)) return undefined;
    return Math.max(0, dateMs - Date.now());
}

/** The target ids of `markChatItemAsDeletedAction` entries in a poll's
 * actions (the "banned" signal anonymous viewers get — one deletion per
 * removed message). */
function deletedActionItemIds(actions: ChatAction[]): string[] {
    const ids: string[] = [];
    for (const action of actions) {
        const id = action.markChatItemAsDeletedAction?.targetItemId;
        if (id) ids.push(id);
    }
    return ids;
}

export class YoutubeChatProvider extends ChatProvider {
    /** true while the poll loop for this channel is running */
    #polling = false;

    constructor(
        channel: string,
        publish: PublishFn,
        onMessage?: (line: ChatLive) => void,
    ) {
        super("youtube", channel, publish, onMessage);
    }

    protected connect(): void {
        if (this.stopped || this.#polling) return;
        this.#polling = true;

        // The config value carries no `@` (normalized in the manager);
        // YouTube's handle does.
        const handle = this.channel.startsWith("@")
            ? this.channel
            : `@${this.channel}`;

        void this.#runPollLoop(handle);
    }

    /** The poll loop: keeps fetching the live-chat continuation until the
     * provider stops, the stream ends or the shared failure budget runs out. */
    async #runPollLoop(handle: string): Promise<void> {
        const errText = (err: unknown): string =>
            err instanceof Error ? err.message : String(err);

        let options: FetchOptions | null = null;
        let failures = 0;
        // The first fetched page is YouTube's buffered history (up to ~50
        // messages, minutes old) — skip it so viewers only see fresh
        // messages arriving live, then take its continuation token.
        let live = false;

        /** Count one failure against the shared budget; resolves true when
         * the loop must give up (full reconnect). The live-page fetch and
         * the polls share this budget so a flapping page (consent
         * interstitial, mid-stream 404) doesn't restart the loop on a
         * single bad tick. */
        const fail = async (err: unknown): Promise<boolean> => {
            if (this.stopped) return true;
            // ScrapeError means the response shape no longer parses —
            // retrying won't help until a reconnect re-resolves it.
            if (err instanceof ScrapeError) {
                this.log(
                    "scrape error",
                    `${errText(err)} (field: ${err.field})`,
                );
                return true;
            }
            failures += 1;
            this.log(options ? "poll" : "live page", errText(err));
            if (failures >= MAX_FAILURES) return true;
            if (err instanceof RateLimitError && err.retryAfterMs) {
                // Honor YouTube's rate-limit ask on this tick, then
                // resume the normal cadence.
                await sleep(err.retryAfterMs);
            }
            return false;
        };

        while (!this.stopped) {
            // (Re)resolve the live page while no continuation is in hand.
            // An offline stream (NotLiveError) or a transient unparseable
            // page lands in the shared failure budget below.
            if (!options) {
                try {
                    options = await fetchLivePage({ handle }, "live");
                    failures = 0;
                } catch (err) {
                    if (await fail(err)) {
                        this.#onEnd();
                        return;
                    }
                    if (this.stopped) return;
                    await sleep(POLL_INTERVAL_MS);
                    continue;
                }
            }

            try {
                const [items, continuation, actions] =
                    await fetchChatWithActions(options);
                failures = 0;
                if (!continuation) {
                    // Empty continuation — the stream ended.
                    this.#onEnd();
                    return;
                }
                options.continuation = continuation;
                if (!live) {
                    live = true;
                } else {
                    this.setConnected(true);
                    // The library folds badges to one image + booleans, so
                    // pull the raw role/membership renderers per message id
                    // and attach them to the parsed items.
                    const badgeMap = badgesByItemId(actions);
                    for (const item of items) {
                        const line = asChatMessage(item, badgeMap.get(item.id));
                        if (!line) continue;
                        this.deliver(line);
                    }
                    // Anonymous viewers never get the banned-user event; a mod's
                    // ban reaches them as one `markChatItemAsDeletedAction`
                    // per deleted message (see `deletedActionItemIds`).
                    const deleted = deletedActionItemIds(actions);
                    if (deleted.length) this.markBanned(deleted);
                }
            } catch (err) {
                if (await fail(err)) {
                    this.#onEnd();
                    return;
                }
            }
            // Fixed cadence. Awaiting the fetch before the next tick also
            // guarantees requests never overlap (overlapping polls would
            // race on the continuation token).
            await sleep(POLL_INTERVAL_MS);
        }
    }

    protected teardown(): void {
        // The poll loop exits on its next `stopped` check.
    }

    /** End the poll loop (stream ended / unrecoverable failure) and reconnect. */
    #onEnd(): void {
        if (this.stopped) return;
        this.#polling = false;
        this.setConnected(false);
        this.scheduleReconnect();
    }
}

// ------------------------------------------------- viewer stats
const FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_YOUTUBE_API_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
const DEFAULT_YOUTUBE_CLIENT_VERSION = "2.20261020.05.00";
const YOUTUBE_UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const LIVE_TAB_PARAMS = "EgZ6AwgB";

type JsonObject = Record<string, unknown>;

function asObject(value: unknown): JsonObject | null {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as JsonObject)
        : null;
}

function findFirst(node: unknown, key: string): unknown {
    if (Array.isArray(node)) {
        for (const item of node) {
            const hit = findFirst(item, key);
            if (hit !== null && hit !== undefined) return hit;
        }
        return null;
    }
    const object = asObject(node);
    if (!object) return null;
    if (key in object) return object[key];
    for (const value of Object.values(object)) {
        const hit = findFirst(value, key);
        if (hit !== null && hit !== undefined) return hit;
    }
    return null;
}

function textOf(value: unknown): string | undefined {
    const object = asObject(value);
    if (!object) return typeof value === "string" ? value : undefined;
    if (typeof object.simpleText === "string") return object.simpleText;
    if (!Array.isArray(object.runs)) return undefined;
    return object.runs
        .map((run) => asObject(run)?.text)
        .filter((text): text is string => typeof text === "string")
        .join("");
}

function parseCount(text: string | undefined): number | undefined {
    const match = text?.match(/[\d][\d.,\u00a0\u202f ]*/);
    if (!match) return undefined;
    const count = Number(match[0].replace(/[.,\u00a0\u202f ]/g, ""));
    return Number.isFinite(count) ? count : undefined;
}

const WATCHING_RE = /\bwatching\b|наблюда|vervolgen| Watching/i;

function searchWatching(node: unknown): number | undefined {
    if (Array.isArray(node)) {
        for (const item of node) {
            const hit = searchWatching(item);
            if (hit !== undefined) return hit;
        }
        return undefined;
    }
    const object = asObject(node);
    if (!object) return undefined;
    for (const [key, value] of Object.entries(object)) {
        if (key === "viewCountText" || key === "viewCount") {
            const text = textOf(value);
            if (text && WATCHING_RE.test(text)) return parseCount(text) ?? 0;
        }
        const hit = searchWatching(value);
        if (hit !== undefined) return hit;
    }
    return undefined;
}

function youtubeInput(channel: string): {
    kind: "id" | "handle";
    value: string;
} {
    let token = channel.trim();
    const url = token.match(
        /youtube\.com\/((?:@[\w.-]+|channel\/UC[\w-]{22}|[\w.-]+))/i,
    );
    if (url) token = url[1]!;
    token = token.replace(/^channel\//i, "").replace(/^\/+/, "");
    if (/^UC[\w-]{22}$/i.test(token)) return { kind: "id", value: token };
    if (/^@[\w.-]+$/.test(token))
        return { kind: "handle", value: token.toLowerCase() };
    if (/^[\w.-]+$/.test(token))
        return { kind: "handle", value: `@${token.toLowerCase()}` };
    throw new Error(`Cannot parse YouTube channel reference: ${channel}`);
}

async function youtubeText(url: string): Promise<string> {
    const res = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
            accept: "text/html",
            "accept-language": "en-US,en;q=0.9",
            "user-agent": YOUTUBE_UA,
        },
    });
    if (!res.ok) throw new Error(`YouTube GET failed: HTTP ${res.status}`);
    return res.text();
}

const youtubeChannelIds = new Map<string, Promise<string>>();

async function resolveYoutubeChannelId(channel: string): Promise<string> {
    const ref = youtubeInput(channel);
    if (ref.kind === "id") return ref.value;
    let resolution = youtubeChannelIds.get(ref.value);
    if (!resolution) {
        resolution = (async () => {
            let lastError: unknown;
            for (const suffix of ["", "/live"]) {
                try {
                    const html = await youtubeText(
                        `https://www.youtube.com/${ref.value}${suffix}`,
                    );
                    const id =
                        html.match(/"externalId":"(UC[\w-]{22})"/)?.[1] ??
                        html.match(
                            /"channelMetadataRenderer":\{[^}]*"externalId":"(UC[\w-]{22})"/,
                        )?.[1] ??
                        html.match(
                            /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]{22})"/,
                        )?.[1] ??
                        html.match(/"channelId":"(UC[\w-]{22})"/)?.[1];
                    if (id) return id;
                } catch (err: unknown) {
                    lastError = err;
                }
            }
            const detail =
                lastError instanceof Error ? `: ${lastError.message}` : "";
            throw new Error(
                `Could not resolve YouTube channel id for ${channel}${detail}`,
                { cause: lastError },
            );
        })();
        youtubeChannelIds.set(ref.value, resolution);
    }
    try {
        return await resolution;
    } catch (err: unknown) {
        youtubeChannelIds.delete(ref.value);
        throw err;
    }
}

let youtubeConfig: Promise<{ apiKey: string; clientVersion: string }> | null =
    null;

function getYoutubeConfig(): Promise<{
    apiKey: string;
    clientVersion: string;
}> {
    youtubeConfig ??= (async () => {
        try {
            const html = await youtubeText("https://www.youtube.com/");
            const apiKey = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/)?.[1];
            const clientVersion = html.match(
                /"INNERTUBE_CLIENT_VERSION":"([^"]+)"/,
            )?.[1];
            if (apiKey && clientVersion) return { apiKey, clientVersion };
            logger.warn("Using fallback InnerTube client config");
        } catch (err: unknown) {
            logger.warn(
                { err: err instanceof Error ? err : undefined, reason: err },
                "Could not refresh InnerTube config",
            );
        }
        return {
            apiKey: DEFAULT_YOUTUBE_API_KEY,
            clientVersion: DEFAULT_YOUTUBE_CLIENT_VERSION,
        };
    })();
    return youtubeConfig;
}

async function youtubeInnertube(
    endpoint: "browse" | "next",
    payload: JsonObject,
): Promise<unknown> {
    const { apiKey, clientVersion } = await getYoutubeConfig();
    const res = await fetch(
        `https://www.youtube.com/youtubei/v1/${endpoint}?key=${apiKey}&prettyPrint=false`,
        {
            method: "POST",
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            headers: {
                "content-type": "application/json",
                origin: "https://www.youtube.com",
                "user-agent": YOUTUBE_UA,
            },
            body: JSON.stringify({
                context: {
                    client: {
                        clientName: "WEB",
                        clientVersion,
                        hl: "en",
                        gl: "US",
                    },
                },
                ...payload,
            }),
        },
    );
    if (!res.ok) throw new Error(`YouTube ${endpoint} HTTP ${res.status}`);
    return res.json();
}

export async function fetchYoutubeStats(
    channel: string,
): Promise<PlatformStats> {
    const channelId = await resolveYoutubeChannelId(channel);
    const browse = await youtubeInnertube("browse", {
        browseId: channelId,
        params: LIVE_TAB_PARAMS,
    });
    const featured = asObject(findFirst(browse, "channelVideoPlayerRenderer"));
    const videoId =
        featured?.videoId ??
        asObject(findFirst(browse, "lockupViewModel"))?.contentId ??
        asObject(findFirst(browse, "watchEndpoint"))?.videoId;
    const watching = searchWatching(browse);
    if (watching !== undefined) {
        return {
            isLive: true,
            viewers: watching,
            title: textOf(featured?.title),
        };
    }
    if (typeof videoId !== "string") return { isLive: false, viewers: 0 };

    const next = await youtubeInnertube("next", { videoId });
    const primary = asObject(findFirst(next, "videoPrimaryInfoRenderer"));
    const viewCount = asObject(primary?.viewCount);
    const viewRenderer = asObject(viewCount?.videoViewCountRenderer);
    const viewText = textOf(viewRenderer?.viewCount);
    const title = textOf(primary?.title);
    const titleData = asObject(primary?.title);
    const badges = Array.isArray(titleData?.badges) ? titleData.badges : [];
    const liveBadge = badges.some((badge) =>
        /LIVE/i.test(
            textOf(asObject(badge)?.metadataBadgeRenderer) ??
                JSON.stringify(badge),
        ),
    );
    const liveViewers =
        viewText && WATCHING_RE.test(viewText)
            ? parseCount(viewText)
            : undefined;
    const isLive = liveViewers !== undefined || liveBadge;
    return {
        isLive,
        viewers: liveViewers ?? 0,
        title,
    };
}
