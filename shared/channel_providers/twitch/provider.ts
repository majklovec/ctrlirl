/**
 * Twitch chat provider — one IRC-over-websocket connection per channel on
 * Twitch's public relay (`wss://irc-ws.chat.twitch.tv`, anonymous
 * `justinfan` nick, no auth). CAP REQ for IRCv3 tags (color, display-name,
 * message id, badges); every PRIVMSG becomes a `twitch.chat` push;
 * PING/PONG keeps the connection alive.
 */

import { ChatProvider } from "@shared/channel_providers/base";
import { parseTwitchBadges } from "@shared/channel_providers/twitch/badges";
import type { ChatLive, PublishFn } from "@shared/channel_providers/types";
import type { PlatformStats } from "@shared/stats/types";

/** Twitch's public IRC relay (no auth, anonymous `justinfan` nick). */
const TWITCH_WS_URL = "wss://irc-ws.chat.twitch.tv:443";

export class TwitchChatProvider extends ChatProvider {
    #ws: WebSocket | null = null;

    constructor(
        channel: string,
        publish: PublishFn,
        onMessage?: (line: ChatLive) => void,
    ) {
        super("twitch", channel, publish, onMessage);
    }

    protected connect(): void {
        const ws = new WebSocket(TWITCH_WS_URL);
        this.#ws = ws;
        ws.addEventListener("open", () => {
            if (this.stopped) return;
            // Request IRCv3 tags (color, display-name, id) for PRIVMSG lines.
            ws.send("CAP REQ :twitch.tv/tags twitch.tv/commands");
            ws.send("PASS SCHMOOPIIE");
            ws.send(
                `NICK justinfan${(1000 + Math.floor(Math.random() * 80000)).toString(16)}`,
            );
            ws.send(`JOIN #${this.channel}`);
            // Re-deliver the rolling buffer so a fresh viewer can top up.
            this.setConnected(true);
        });
        ws.addEventListener("message", (ev: MessageEvent) =>
            this.#onIrcMessage(
                typeof ev.data === "string" ? ev.data : String(ev.data),
            ),
        );
        ws.addEventListener("close", () => {
            if (this.stopped) {
                this.#ws = null;
                return;
            }
            this.setConnected(false);
            this.scheduleReconnect();
        });
        ws.addEventListener("error", () => ws.close());
    }

    protected teardown(): void {
        this.#ws?.close();
        this.#ws = null;
    }

    #onIrcMessage(data: string): void {
        // One WebSocket frame can carry several IRC lines, \r\n-separated.
        for (const line of data.split("\r\n")) {
            if (!line) continue;
            // PING keeps the connection alive.
            if (line.startsWith("PING")) {
                this.#ws?.send("PONG :tmi.twitch.tv");
                continue;
            }
            // A mod banned a user — their history lines become banned.
            if (line.includes("CLEARCHIT")) {
                this.#onClearChat(line);
                continue;
            }
            if (!line.includes("PRIVMSG")) continue;
            const chatLine = asChatMessage(line);
            if (!chatLine) continue;
            this.deliver(chatLine);
        }
    }

    /**
     * `:tmi.twitch.tv CLEARCHIT #channel :<target>` — a user was banned (their
     * messages cleared) or, with no matching user, a channel-wide clear. The
     * trailing `:target` is only a real display name when it matches a user in
     * our history, so `banUser` is a safe discriminator: a clear's free-text
     * reason matches no one and marks nothing.
     */
    #onClearChat(line: string): void {
        const { rest } = parseTags(line);
        const match = rest.match(/CLEARCHIT\s+#\S+\s*(:\S+)?/);
        const target = match?.[1]?.slice(1);
        if (target) this.banUser(target);
    }
}

/** IRCv3 tag block at the start of a line (`@a=b;c=d;rest` tag values come
 * back escaped: `\s` space, `\:` semicolon, `\\` backslash). */
function parseTags(line: string): {
    tags: Record<string, string>;
    rest: string;
} {
    const default_ = { tags: {} as Record<string, string>, rest: line };
    if (!line.startsWith("@")) return default_;
    const spaceIdx = line.indexOf(" ");
    if (spaceIdx === -1) return default_;
    const tags: Record<string, string> = {};
    line.slice(1, spaceIdx)
        .split(";")
        .forEach((pair) => {
            const eq = pair.indexOf("=");
            if (eq === -1) {
                tags[pair] = "";
            } else {
                tags[pair.slice(0, eq)] = pair
                    .slice(eq + 1)
                    .replace(/\\s/g, " ")
                    .replace(/\\:/g, ";")
                    .replace(/\\\\/g, "\\");
            }
        });
    return { tags, rest: line.slice(spaceIdx + 1) };
}

/**
 * Map one IRC PRIVMSG line to the wire shape (message id, display name,
 * color and badges all come from the IRCv3 tag block).
 */
function asChatMessage(raw: string): ChatLive | null {
    const { tags, rest } = parseTags(raw);
    const match = rest.match(/^:([^!]+)![^ ]+ PRIVMSG [^ ]+ :(.+)$/);
    if (!match) return null;
    const text = match[2];
    const username = tags["display-name"] || match[1];
    const color =
        typeof tags.color === "string" && /^#[0-9a-fA-F]{6}$/.test(tags.color)
            ? tags.color
            : undefined;
    const id = tags.id || `${username}:${text}:${Date.now()}`;
    const out: ChatLive = { id, username, text, ts: Date.now() };
    if (color) out.color = color;
    const badges = parseTwitchBadges(tags.badges ?? "");
    if (badges) out.badges = badges;
    return out;
}

// ------------------------------------------------- viewer stats
const FETCH_TIMEOUT_MS = 10_000;
const TWITCH_GQL = "https://gql.twitch.tv/gql";
const TWITCH_CLIENT_ID = "kimne78kx3ncx6brgo4mv6wki5h1ko";

export async function fetchTwitchStats(
    channel: string,
): Promise<PlatformStats> {
    const res = await fetch(TWITCH_GQL, {
        method: "POST",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
            "Client-ID": TWITCH_CLIENT_ID,
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            query: `query GetViewerCount($login: String!) {
                user(login: $login) {
                    stream {
                        viewersCount
                        title
                        game { name }
                    }
                }
            }`,
            variables: { login: channel },
        }),
    });
    if (!res.ok) throw new Error(`Twitch stats HTTP ${res.status}`);
    const payload = (await res.json()) as {
        errors?: { message?: string }[];
        data?: {
            user?: {
                stream?: {
                    viewersCount?: number;
                    title?: string;
                    game?: { name?: string };
                } | null;
            } | null;
        };
    };
    if (payload.errors?.length)
        throw new Error(
            `Twitch stats: ${payload.errors.map((e) => e.message ?? "query error").join("; ")}`,
        );
    const stream = payload.data?.user?.stream ?? null;
    return {
        viewers: stream?.viewersCount ?? 0,
        isLive: stream !== null,
        title: stream?.title,
        category: stream?.game?.name,
    };
}
