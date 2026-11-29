/*
 * SRTLA shapes of the encoder's outbound leg (10-SRTLA).
 *
 * ctrlirl-coder bonds the SRT stream itself (`sink = "srtla"`): it opens one
 * UDP socket per uplink source IP and sends the SRTLA stream to the receiver
 * (`srtla_rec` on the relay, or a compatible endpoint). Its HTTP API serves
 * the aggregator state at `GET /srtla`; `coderSrtlaStats` maps that snapshot
 * onto the per-link stats the UI shows.
 */

// ----------------------------------------------------------------------
// Types
// ----------------------------------------------------------------------

export type SrtlaMode = "classic" | "enhanced";
export const SRTLA_MODES: readonly SrtlaMode[] = ["classic", "enhanced"];

/** Scheduler options of the SRTLA sink. */
export interface SrtlaOptions {
    mode?: SrtlaMode;
}

/** The result of the `*.options` RPC: the effective options + live application. */
export interface SrtlaOptionsResult {
    options: SrtlaOptions;
    applied: boolean;
}

/** The encoder's SRTLA telemetry endpoint (`srtlaControl` status fragment). */
export interface SrtlaControlState {
    supported: boolean;
    connected: boolean;
}

/** The SRTLA receiver the encoder sends to. */
export interface SrtlaTarget {
    remoteHost: string;
    remotePort: string;
}

/** The running (or last) SRTLA leg: target, reload counters. */
export interface SrtlaState {
    running: boolean;
    remoteHost?: string;
    remotePort?: string;
    startedAt?: number;
    lastReloadAt?: number;
    reloadCount?: number;
}

/** The persisted config section of the leg (the encoder stores it under `stream`). */
export interface SrtlaConfig {
    mode: SrtlaMode;
    remoteHost: string;
    remotePort: string;
}

/** Per-link stats the UI shows (one bonded uplink). */
export interface SrtlaLinkStats {
    ip: string;
    label?: string;
    connected: boolean;
    timed_out: boolean;
    bitrate_bytes_per_sec: number;
    rtt_ms: number;
    rtt_min_ms: number;
    window: number;
    in_flight: number;
    nak_count: number;
    cc_loss_permille?: number;
    cc_state?: string;
    cc_target_bps?: number;
    quality_multiplier?: number;
    base_score?: number;
    weak?: boolean;
    weak_reason?: string;
    stall_gated?: boolean;
    sole_carrier?: boolean;
}

/** The per-second stats snapshot pushed to the UI. */
export interface SrtlaStats {
    mode?: SrtlaMode;
    active_links: number;
    total_links: number;
    total_in_flight: number;
    total_window: number;
    links: SrtlaLinkStats[];
}

/** The `stream.stats` push. */
export interface SrtlaStatsEvent {
    at: number;
    stats: SrtlaStats | null;
}

// ----------------------------------------------------------------------
// ctrlirl-coder `GET /srtla` → UI stats
// ----------------------------------------------------------------------

const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) ? v : 0;

/**
 * Map one ctrlirl-coder `/srtla` snapshot onto the UI stats. `rttMin` keeps
 * the lowest RTT seen per uplink IP across calls (the snapshot only carries
 * the last measurement); pass the same map for the life of the stream.
 */
export function coderSrtlaStats(
    raw: unknown,
    rttMin: Map<string, number> = new Map(),
): SrtlaStats | null {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    if (!Array.isArray(r.uplinks)) return null;
    const links = r.uplinks
        .filter(
            (u): u is Record<string, unknown> =>
                !!u && typeof u === "object" && typeof u.ip === "string",
        )
        .map((u): SrtlaLinkStats => {
            const ip = u.ip as string;
            const rtt = num(u.rtt_ms);
            if (rtt > 0) rttMin.set(ip, Math.min(rttMin.get(ip) ?? rtt, rtt));
            return {
                ip,
                connected: u.established === true,
                timed_out: u.timed_out === true,
                bitrate_bytes_per_sec: num(u.bitrate_bps),
                rtt_ms: rtt,
                rtt_min_ms: rttMin.get(ip) ?? rtt,
                window: num(u.window),
                in_flight: num(u.in_flight),
                nak_count: num(u.nak_burst),
            };
        });
    return {
        ...(r.mode === "classic" || r.mode === "enhanced"
            ? { mode: r.mode }
            : {}),
        active_links: num(r.active_conns),
        total_links: links.length,
        total_in_flight: links.reduce((sum, l) => sum + l.in_flight, 0),
        total_window: links.reduce((sum, l) => sum + l.window, 0),
        links,
    };
}

/**
 * The device-summary fragment of a stats push: the total bitrate (bytes/s
 * across all links) and the link counts, merged into the device list row.
 */
export function srtlaStatsSummary(ev: SrtlaStatsEvent): {
    bitrate?: number;
    activeLinks?: number;
    totalLinks?: number;
} {
    return ev.stats
        ? {
              bitrate: ev.stats.links.reduce(
                  (sum, l) => sum + (l.bitrate_bytes_per_sec || 0),
                  0,
              ),
              activeLinks: ev.stats.active_links,
              totalLinks: ev.stats.total_links,
          }
        : {};
}
