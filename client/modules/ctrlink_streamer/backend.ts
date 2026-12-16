/*
 * ctrlink_streamer module (encoder side). For every relay-announced uplink
 * carrying a `tunnel` offer, the encoder builds one per-uplink `rltun<R>_<if>`
 * plain-UDP↔TUN vif (udpip.ts, `R` = the relay's stable index on this
 * encoder), and, with `autoRegisterUplink` on, registers
 * each vif IP as a `network.uplinks` entry via `syncVifUplinks` so
 * the SRTLA sender picks the extra paths up without user intervention (spec
 * 100-ctrlink §6, §7.2, §8.3). The tunnel vifs ARE the transport — there is
 * no GRETAP L2/TUN path.
 *
 * The module runs permanently on encoders: discovery listens for relay
 * announces and the vifs reconcile to the offered set as it changes, so the
 * encoder is always able to pick up relay interface updates. There is no
 * start/stop — the module starts with the device process.
 *
 * Relays are learned by UDP announce (discovery.ts) — the encoder listens on
 * the well-known discovery port and keeps a TTL'd registry of the relays it
 * hears. The learned relays are mirrored to the `network.ctrlink` capability
 * so the network card groups the shared interfaces per relay.
 *
 * Control plane (TODO/protocol.md): discovery is bidirectional. The encoder
 * ALSO broadcasts an `encoder_id` announce so relays find us, and runs a
 * small WebSocket server (ws_server.ts) on the configured `wsPort`: each
 * relay connects, sends a `hello` snapshot + `interface_added` /
 * `interface_removed` / `interface_up` / `interface_down` events, which are
 * merged into the same registry (onRelayWsMessage). The `tunnel` offers in
 * those messages drive the per-uplink vif reconcile — down/removed paths
 * stop their vifs (the port mapping survives), re-up paths rebuild them.
 * No key exchange: the relay pins this encoder as a single peer on its side.
 */
import { hostname } from "node:os";
import { requireCapability } from "@shared/capabilities";
import type { BackendModule, Params } from "@shared/contracts/backend_module";
import type {
    CtrlinkRegistry,
    Uplinks,
} from "@shared/contracts/module_capabilities";
import {
    CTRLINK_RELAY_WS_PROTOCOL,
    type CtrlinkDiscoveredRelay,
    type CtrlinkRelayWsMessage,
    type CtrlinkSharedEndpoint,
} from "@shared/ctrlink_discovery";
import {
    MDNS_ENCODER_SERVICE,
    MDNS_RELAY_SERVICE,
    type MdnsFound,
    startMdnsAdvertiser,
    startMdnsBrowser,
} from "@shared/ctrlink_mdns";
import { defaultSourceIp } from "@shared/ip";
import { sectionLogger } from "@shared/logger";
import {
    ApiError,
    oneOf,
    optionalInt,
    requireBoolean,
    requireString,
} from "@shared/params";
import { errorMessage } from "@shared/util";
import type { ModuleCore } from "../../backend/module_core";
import {
    type EncoderInfo,
    forgetRelay,
    isIpv4Literal,
    knownRelays,
    lastEncoderUdpAnnounceAt,
    noteMdnsRelay,
    noteRelay,
    relayEndpoints,
    startDiscovering,
    startEncoderAnnouncing,
    stopDiscovering,
    stopEncoderAnnouncing,
} from "./discovery";
import logWording from "./log";
import type {
    CtrlinkLogLevel,
    CtrlinkStreamerConfig,
    CtrlinkStreamerRuntimeStatus,
    CtrlinkStreamerTunnelStatus,
    CtrlinkStreamerView,
} from "./types";

const log = sectionLogger("ctrlink_streamer");

import type {
    CtrlinkRelayIface,
    CtrlinkTunnelSpec,
} from "@shared/ctrlink_discovery";
import { routeDev, routeOnLink } from "@shared/ip_route";
import {
    configureEncoderTunnels,
    type EncoderTunnelOffer,
    encoderVifSnapshot,
    hasEncoderTunnels,
    reconcileEncoderTunnels,
    stopEncoderTunnels,
} from "./udpip";
import { type RelayWsConn, startRelayWsServer } from "./ws_server";

const LOG_LEVELS: readonly CtrlinkLogLevel[] = [
    "trace",
    "debug",
    "info",
    "warn",
    "error",
];

/** Core bag, bound at discovery and re-filled at start. */
let core: ModuleCore;
/** The network module's uplinks layer (bonded file + programmatic add/remove). */
let uplinks: Uplinks;
/** The network module's Ctrlink relays registry (surfaced on the network card). */
let ctrlinkReg: CtrlinkRegistry;
/**
 * The relay `tunnel` offers, keyed by relay host. Populated from the WS
 * `hello` + `interface_*` events; drives the encoder's `rltun<R>_<if>` vifs.
 * Each
 * entry carries the relay iface IP (for the on-link filter) + the full
 * `tunnel` spec. An entry with `removedAt` set is a grace-period tombstone:
 * the relay stopped advertising it (flap) but the vif is kept alive until the
 * window closes so a brief outage does not tear the vif down.
 */
const tunnelOffers = new Map<
    string,
    { ip: string; spec: CtrlinkTunnelSpec; removedAt?: number }[]
>();
/** Injectable clock for the offer grace window (tests advance it to run the
 * window deterministically without real-time waits). */
let nowClock: () => number = () => Date.now();
export function setNowClockForTest(f: (() => number) | null): void {
    nowClock = f ?? (() => Date.now());
}
/** The offer grace window in ms; read from config at start (default 30s). The
 * periodic vif watchdog (below) is what performs the teardown once expired. */
let offerGraceMs = 30_000;
/** The relay's uplink iface IPs (hello interface list) per offer host: the
 * stable identity used to re-key a transport-peer-keyed offer to the
 * canonical announced host once the UDP announce lands. Kept separate from
 * the card registry, which drops the transient peer-IP entry. */
const offerIfaceIps = new Map<string, Set<string>>();
/**
 * Sticky 0-based index per relay host, assigned on first sight and never
 * reused. The index names the encoder's vifs `rltun<index>_<if>` so two relays
 * that both expose an `eth0` uplink produce distinct netdev names; and a
 * relay that drops and re-announces keeps its index, so its vifs (plus
 * route tables and uplink ids) survive WS flaps without being rebuilt.
 */
const relayIndexes = new Map<string, number>();
/** The encoder's ded-link iface (destination of the transport-isolation
 * route). Derived from the first relay's WS peer address's iface. */
let tunnelTransportDev = "eth0";
/** SRTLA uplink ids registered for the tunnel vifs (vif IP → id), for cleanup. */
const tunnelUplinkIds = new Map<string, string>();

// ----------------------------------------------------------------------
// Config (persisted as `state.data.ctrlinkStreamer`; §6.4)
// ----------------------------------------------------------------------
function defaultConfig(): CtrlinkStreamerConfig {
    return {
        prefixLength: 24,
        mtu: 1400,
        keepaliveIntervalMs: 5_000,
        autoRegisterUplink: true,
        tunnel: true,
        runtimeStatusFile: "/tmp/ctrlink-status.json",
        logLevel: "info",
        wsPort: 8190,
        announceToken: "",
        tunnelOfferGraceMs: 30_000,
    };
}

const stored = (): Partial<CtrlinkStreamerConfig> =>
    (core.state.data.ctrlinkStreamer ?? {}) as Partial<CtrlinkStreamerConfig>;

/** Defaults + stored values; never throws on missing config. */
function config(): CtrlinkStreamerConfig {
    return { ...defaultConfig(), ...stored() };
}

/** Merge `patch` into the section and persist it complete (stable file). */
async function save(patch: Partial<CtrlinkStreamerConfig>): Promise<void> {
    const s = { ...config(), ...patch };
    core.state.data.ctrlinkStreamer = { ...s } satisfies CtrlinkStreamerConfig;
    await core.saveState();
}

// ----------------------------------------------------------------------
// Runtime status
// ----------------------------------------------------------------------
function tunnelStatuses(): CtrlinkStreamerTunnelStatus[] {
    const out: CtrlinkStreamerTunnelStatus[] = [];
    for (const v of encoderVifSnapshot()) {
        // The relay that owns this vif (its WS control-channel host). The
        // spec — if the relay is still offering it — carries the UDP port.
        const spec = (tunnelOffers.get(v.relayId) ?? []).find(
            (e) => e.spec.peerAddr === v.localIp,
        )?.spec;
        out.push({
            interfaceName: v.name,
            interfaceAddress: v.localIp,
            relayHost: v.relayId,
            relayPort: spec?.udpPort ?? 0,
            uplinkRegistered: tunnelUplinkIds.has(v.localIp),
            // Per-vif L3 counters live in the kernel; the module surfaces
            // none, so these read 0 by design.
            stats: { txPackets: 0, rxPackets: 0 },
        });
    }
    return out;
}

function runtimeStatus(): CtrlinkStreamerRuntimeStatus {
    const statuses = tunnelStatuses();
    const running = statuses.length > 0;
    return {
        state: running ? "running" : "idle",
        running,
        tunnels: statuses,
        // The kernel owns the tunnel vifs' L3 counters; the module surfaces none.
        txPackets: 0,
        rxPackets: 0,
        txBytes: 0,
        rxBytes: 0,
        // How recently this encoder announced itself so relays stay in touch.
        lastMdnsAnnounceAt,
        lastUdpAnnounceAt: lastEncoderUdpAnnounceAt(),
    };
}

// ----------------------------------------------------------------------
// Encoder tunnel vif sync (one vif per offered uplink)
// ----------------------------------------------------------------------
/**
 * True when `destIp` is directly on-link on one of THIS host's own interfaces
 * (the kernel answers `ip route get <destIp>` with a plain `dev <iface>` and no
 * `via` gateway), and that interface is a real LAN NIC — not loopback, a
 * tunnel vif, or a relay bridge. Used to skip relay-announced interfaces whose
 * subnet the encoder already reaches locally: the tunnel would just add a
 * competing path, so it is not created.
 *
 * Fails closed (`false` → keep the tunnel) on `ip` failure, an empty
 * (DRY_RUN) result, or a gateway route, so an ambiguous routing state never
 * silently drops a path.
 */
async function isLocallyOnLink(destIp: string): Promise<boolean> {
    if (!destIp) return false;
    let out = "";
    try {
        out = (await core.run("ip", ["route", "get", destIp], true)).trim();
    } catch {
        return false;
    }
    if (!out) return false;
    if (!routeOnLink(out)) return false; // routed via a gateway, not on-link.
    const dev = routeDev(out);
    return !!dev && dev !== "lo" && !/^br-/.test(dev);
}

/**
 * Re-key tunnel offers from the WS transport peer IP to the canonical
 * announced host. The hello path can only resolve the canonical host for a
 * relay that is ALREADY known; when the WS hello lands first (fresh encoder
 * boot, empty registry) the offers key to the ded-link peer IP. Once the UDP
 * announce arrives, the relay's endpoint IP appears under both the peer-IP
 * offer entry and the announced entry — that shared endpoint is the stable
 * identity, so migrate the offer (and its pinned relay index, keeping the
 * `rltun<R>_*` vif names) to the announced host. The vif is rebuilt once:
 * its `relayId` must track the canonical host or the network card's relay →
 * tunnel mapping leaves the tunnel orphaned ("No active tunnels").
 */
function rekeyTunnelOffersToCanonical(): void {
    const known = knownRelays();
    for (const host of [...tunnelOffers.keys()]) {
        // Only offers a WS hello seeded to the transport peer IP (a hello that
        // landed before any announce). Announce-keyed offers are already
        // canonical and are NOT in `wsSeededHosts`, so the re-key is
        // idempotent — it fires exactly once, at the announce.
        if (!isIpv4Literal(host) || !wsSeededHosts.has(host)) continue;
        // The canonical entry is the one the SAME physical relay announced:
        // it shares an endpoint IP with the relay's uplink set (the offer
        // records it at hello time, so the match survives the card registry
        // dropping the transient peer-IP entry). Only announced entries are
        // eligible targets — a WS-seeded peer-IP entry is excluded, so we
        // never bounce between two transport addresses.
        const relayIfaceIps = offerIfaceIps.get(host);
        if (!relayIfaceIps || relayIfaceIps.size === 0) continue;
        const canonical = known.find(
            (r) =>
                isIpv4Literal(r.host) &&
                r.host !== host &&
                !wsSeededHosts.has(r.host) &&
                [...relayIfaceIps].some((ip) => relayEndpoints(r).has(ip)),
        );
        if (canonical) rekeyOffersTo(host, canonical.host);
    }
}

/** Migrate one offer's key (+ pinned relay index, + channel host mapping)
 * from `from` to `to`, keeping the `rltun<R>_*` vif names stable. */
function rekeyOffersTo(from: string, to: string): void {
    const list = tunnelOffers.get(from);
    if (list) {
        tunnelOffers.delete(from);
        tunnelOffers.set(to, list);
    }
    // The relay's uplink set belongs to the relay, not the offer's key —
    // move it so a later re-key (or the idempotency guard) still sees it.
    const ips = offerIfaceIps.get(from);
    if (ips && ips.size > 0) {
        offerIfaceIps.delete(from);
        const target = offerIfaceIps.get(to) ?? new Set<string>();
        for (const ip of ips) target.add(ip);
        offerIfaceIps.set(to, target);
    }
    const idx = relayIndexes.get(from);
    if (idx !== undefined) {
        relayIndexes.delete(from);
        const taken = new Set(relayIndexes.values());
        relayIndexes.set(to, taken.has(idx) ? relayIndexes.size : idx);
    }
    for (const [id, h] of wsRelayHosts)
        if (h === from) wsRelayHosts.set(id, to);
    log.info(
        `re-keyed tunnel offers ${from} → ${to} (canonical announced host)`,
    );
}

/**
 * Reconcile the encoder's tunnel vifs: build a `rltun<R>_<if>` per offered
 * uplink (skipping on-link ones) and register each vif IP as an SRTLA uplink.
 * Coalesced + best-effort: a failure never blocks the TUN reconcile.
 */
async function doSyncEncoderTunnels(): Promise<void> {
    const c = config();
    // Compat alias: `tunnel` replaces `wireGuard`; read `tunnel ?? wireGuard`.
    configureEncoderTunnels({
        enabled: c.tunnel ?? c.wireGuard ?? true,
        transportDev: tunnelTransportDev,
    });
    // The announce can arrive AFTER the WS hello (boot race) — converge the
    // offer keys to the canonical host so the vif `relayId` matches the
    // registry entry the UI groups by.
    rekeyTunnelOffersToCanonical();
    const offers: EncoderTunnelOffer[] = [];
    const now = nowClock();
    const grace = offerGraceMs;
    for (const [host, list] of tunnelOffers) {
        // Drop grace-expired tombstones: the window closed without a
        // re-announce, so the vif is torn down. Live offers and not-yet-expired
        // (graced) tombstones are kept — a graced tombstone still names its vif.
        const kept = list.filter(
            (o) => o.removedAt === undefined || now - o.removedAt < grace,
        );
        if (kept.length) tunnelOffers.set(host, kept);
        else tunnelOffers.delete(host);
        if (!kept.length) continue;
        // First sight of a relay host → assign (and pin) its index. The index
        // names the encoder's vifs `rltun<index>_<if>` so two relays that both
        // expose an `eth0` uplink produce distinct netdev names rather than
        // clashing on one name.
        let idx = relayIndexes.get(host);
        if (idx === undefined) {
            idx = relayIndexes.size;
            relayIndexes.set(host, idx);
        }
        for (const { ip, spec } of kept) {
            // On-link filter (explicit requirement): an uplink the encoder
            // already reaches directly is not tunnelled.
            if (ip && (await isLocallyOnLink(ip))) continue;
            offers.push({ relayId: host, relayIndex: idx, spec });
        }
    }
    await reconcileEncoderTunnels(offers, new Set<string>());
    await syncVifUplinks(c.autoRegisterUplink);
}

// Single-flight + re-run: the tunnel reconcile is triggered from several
// asynchronous paths (boot, WS hello, relay updates). The udpip module's
// `inFlight` guard would silently drop a reconcile that arrives while one is
// already running — losing any offers that landed in the gap. Serializing here
// and re-running after each flush guarantees the freshest `tunnelOffers`
// always wins, so a WS hello is never dropped and the state converges.
let tunnelSyncChain: Promise<void> = Promise.resolve();
/** Exported for the backend tests (drives the reconcile + offer re-key net). */
export function syncEncoderTunnels(): Promise<void> {
    const run = tunnelSyncChain.then(() => doSyncEncoderTunnels());
    // Keep the chain alive even if one pass throws, and never surface the
    // (best-effort) failure to callers.
    tunnelSyncChain = run.catch(() => {});
    return tunnelSyncChain;
}

/** Register / drop the tunnel vif IPs as SRTLA uplinks. */
async function syncVifUplinks(autoRegister: boolean): Promise<void> {
    const live = new Map<string, string>(); // vif IP → uplink id
    for (const v of encoderVifSnapshot()) {
        live.set(v.localIp, `ctrlink:tun:${v.name}`);
    }
    // Drop stale uplink registrations.
    for (const [ip, id] of [...tunnelUplinkIds]) {
        if (!live.has(ip)) {
            try {
                await uplinks.remove(id);
            } catch (e) {
                log.warn(`ctrlink_streamertunnel uplink remove failed: ${e}`);
            }
            tunnelUplinkIds.delete(ip);
        }
    }
    if (!autoRegister) return;
    // Add missing ones.
    for (const [ip, id] of live) {
        if (tunnelUplinkIds.has(ip)) continue;
        try {
            const name = id.replace("ctrlink:tun:", "");
            await uplinks.add({ id, source: ip, label: `Ctrlink (${name})` });
            tunnelUplinkIds.set(ip, id);
        } catch (e) {
            log.warn(`ctrlink_streamertunnel uplink add failed: ${e}`);
        }
    }
}

// ----------------------------------------------------------------------
// Discovery wiring
// ----------------------------------------------------------------------
/** Mirror the discovered relays to the network card's per-relay grouping.
 * `wsConnected` marks the relays with a live control-channel WebSocket so the
 * card can show a green "connected" dot (protocol.md §3). */
function syncRegistry(relays: CtrlinkDiscoveredRelay[]): void {
    try {
        const seen = new Set(relays.map((r) => r.host));
        // Registry keys inside the hello→close WS window (protocol.md §3).
        const wsConnectedHosts = new Set(wsRelayHosts.values());
        // Drop stale registry entries no longer present — EXCEPT the one a
        // live control channel owns (keyed to the ded-link peer IP when the
        // hello landed before any announce): dropping it would orphan the
        // tunnel offers until the channel re-resolves, and the card would lose
        // the relay mid-snapshot. The TTL sweep + WS close reap it properly.
        const wsOwedHosts = new Set(wsRelayHosts.values());
        for (const r of ctrlinkReg.listRelays()) {
            if (!seen.has(r.host) && !wsOwedHosts.has(r.host))
                ctrlinkReg.dropRelay(r.host);
        }
        for (const r of relays) {
            ctrlinkReg.upsertRelay({
                host: r.host,
                hostname: r.hostname,
                interfaces: r.interfaces,
                lastSeen: r.lastSeen,
                wsConnected: wsConnectedHosts.has(r.host),
            });
        }
    } catch (e) {
        log.warn(`ctrlink_streamerregistry sync failed: ${errorMessage(e)}`);
    }
}

/**
 * Re-publish the network-card relay registry with fresh `wsConnected` flags.
 * Called when a control-channel WebSocket CLOSES: the relay entry stays in the
 * registry until its TTL sweeps it, but the green "connected" dot must go away
 * immediately. (The OPEN path needs no extra call — the relay's `hello`
 * re-registers it, which re-syncs with the flag already set.)
 */
function pushWsStatus(): void {
    syncRegistry(knownRelays());
    core.notifyStateChange();
}

/** A discovery shape change: re-sync the registry + reconcile the WG vifs.
 *
 * The card must list discovered relays as soon as they appear, so the state
 * is pushed immediately — the vif reconcile runs in the background and
 * notifies when it settles.
 */
async function onDiscoveredRelays(
    relays: CtrlinkDiscoveredRelay[],
): Promise<void> {
    syncRegistry(relays);
    // Push immediately so the card lists the discovered relays. This is a
    // display update and must NOT be gated behind the vif reconcile, which
    // creates netdevs and can be slow.
    log.info(
        `${relays.length} relays discovered — notifying + reconciling vifs`,
    );
    core.notifyStateChange();
    // Reconcile the tunnel vif set in the background: a stuck/failed vif never
    // blocks the UI, and the state is pushed once it settles.
    void syncEncoderTunnels()
        .catch((error) => {
            log.warn(
                `ctrlink_streamervif reconcile after discovery failed: ${errorMessage(error)}`,
            );
        })
        .finally(() => core.notifyStateChange());
}

let mdnsBrowseStop: (() => void) | undefined;
let mdnsAdvertiseStop: (() => void) | undefined;
/** Epoch ms of the encoder's last mDNS self-advertise (so relays find it).
 * The UDP one lives in `discovery.lastEncoderUdpAnnounceAt()`. Both surface
 * on the Network card (encoder role). */
let lastMdnsAnnounceAt: number | undefined;
/** True once the discovery UDP socket + mDNS browser are up. `startDiscovering`
 * wipes the registry (see `stopDiscovering`), so re-running it on every 5s
 * autostart `resume()` evicted the WS relay (and its tunnel state) — the
 * tunnel path fell back to nothing. Guard it like `ensureControlPlane`. */
let discoveryStarted = false;

/** Periodic vif reconcile cadence. The event-driven reconciles (WS hello,
 * interface events, UDP discovery) cover the ordinary flap, but a vif whose
 * UDP/TUN transport dies WITHOUT a control-channel event (a relay restart that
 * keeps its ports, a network flap the WS never saw) is never rebuilt by them —
 * this timer is what notices `isRunning() === false` and rebuilds it. On the
 * order of the WS keepalive, so a dead leg recovers in seconds, not minutes. */
const VIF_RECONCILE_INTERVAL_MS = 5_000;
let vifWatchdog: ReturnType<typeof setInterval> | undefined;

/** Idempotently start the periodic vif reconcile; `start()` and `resume()`
 * both call it, so the 5s autostart retry never spawns a second timer. */
function startVifWatchdog(): void {
    if (vifWatchdog) return;
    vifWatchdog = setInterval(() => {
        // Best-effort: a stuck reconcile logs inside and never becomes fatal.
        void syncEncoderTunnels().catch((e) =>
            log.warn(`periodic vif reconcile failed: ${errorMessage(e)}`),
        );
    }, VIF_RECONCILE_INTERVAL_MS);
    // No `unref`: Bun's `Timeout.unref()` clears the timer, which would stop
    // the watchdog entirely (dead vifs would never be rebuilt).
}

function stopVifWatchdog(): void {
    if (vifWatchdog) clearInterval(vifWatchdog);
    vifWatchdog = undefined;
}

function ensureDiscovery(): void {
    if (discoveryStarted) return;
    discoveryStarted = true;
    // Always wire the change callback: it also serves as the registration
    // path for relays handed over via the control server (`noteRelay`). In
    // dry-run the UDP socket is skipped, but relaying still converges.
    startDiscovering((rels) => void onDiscoveredRelays(rels), {
        dryRun: core.config.DRY_RUN,
        protectedHosts: () => wsLivePeers,
    });
    // mDNS path (protocol.md §3): browse for relay services. TXT is compact
    // (≤255 B) and may truncate the endpoint list, so `noteMdnsRelay` keeps
    // the longer of the known / seen endpoint sets (the WS hello stays
    // authoritative).
    mdnsBrowseStop?.();
    mdnsBrowseStop = startMdnsBrowser({
        service: MDNS_RELAY_SERVICE,
        dryRun: core.config.DRY_RUN,
        onFound: (f: MdnsFound): void => {
            const host = f.fields.get("ip");
            if (!host || !isIpv4Literal(host)) return;
            const endpoints: CtrlinkSharedEndpoint[] = [];
            for (const part of (f.fields.get("i") ?? "").split(";")) {
                const m = /^(.+)=([0-9.]+):(\d+)$/u.exec(part.trim());
                if (m && isIpv4Literal(m[2]))
                    endpoints.push({
                        name: m[1],
                        address: m[2],
                        listenPort: Number(m[3]),
                    });
            }
            noteMdnsRelay(host, f.fields.get("h") ?? undefined, endpoints);
        },
    });
}

// ----------------------------------------------------------------------
// Encoder → relay control plane (protocol.md §2–§5)
// ----------------------------------------------------------------------
/**
 * The encoder's discoverable endpoint for the announce broadcast (protocol.md
 * §2.1): id, IP, WS port, protocol version + optional token. The IP is the
 * machine's LAN egress address (`defaultSourceIp`) — the address a relay
 * reaches this box on. Returns null when there is nothing to advertise.
 */
export function encoderInfo(): EncoderInfo | null {
    const c = config();
    const ip = defaultSourceIp() ?? undefined;
    if (!ip) return null;
    return {
        encoderId: hostname() || "ctrlirl-encoder",
        ip,
        wsPort: c.wsPort,
        proto: CTRLINK_RELAY_WS_PROTOCOL,
        token: c.announceToken || undefined,
    };
}

/** The relay WS server (stopped on port/token change at module restart). */
let wsServer: Bun.Server<RelayWsConn> | null = null;
/**
 * Identity of the control plane currently running (port + token), so
 * `ensureControlPlane()` is idempotent: the per-5s autostart retry re-runs
 * `resume()` → `ensureControlPlane()`, and naively recreating the server
 * every time dropped the live relay WS mid-handshake.
 * Null = no (usable) control plane → build below.
 */
let controlPlaneKey: string | null = null;

/**
 * Start (or restart) the relay WebSocket server + the encoder announce
 * broadcast. The WS server's message callback merges relay interface state
 * into the discovered-relay registry, so the TUN reconcile reacts to
 * `interface_down` / `interface_removed` / `interface_added` / `interface_up`
 * (protocol.md §4–§5) — and a full `hello` snapshot replaces the relay's
 * known interface set wholesale.
 */
function ensureControlPlane(): void {
    const c = config();
    // Idempotent guard: a live server with the same port/token is left
    // untouched. The per-5s autostart retry (resume → ensureControlPlane)
    // otherwise tore down the server every cycle, dropping the live relay
    // WS mid-handshake before it could deliver the tunnel-offer hello.
    const key = `${c.wsPort}\u0000${c.announceToken}`;
    if (wsServer !== null && controlPlaneKey === key) return;
    controlPlaneKey = key;
    wsServer?.stop(true);
    wsServer = null;
    // A stopped server has no peers — never sweep-protect a stale IP, and no
    // relay is WS-connected across the restart (its channel is gone).
    wsLivePeers.clear();
    wsRelayHosts.clear();
    wsSeededHosts.clear();
    if (core.config.DRY_RUN) return;
    wsServer = startRelayWsServer({
        port: c.wsPort,
        token: c.announceToken,
        onMessage: (conn, msg: CtrlinkRelayWsMessage) => {
            onRelayWsMessage(conn.relayId, msg, conn.remoteAddress);
        },
        onOpen: (conn) => {
            if (conn.remoteAddress && isIpv4Literal(conn.remoteAddress))
                wsLivePeers.add(conn.remoteAddress);
        },
        onClose: (conn) => {
            if (conn.relayId) wsRelayHosts.delete(conn.relayId);
            if (conn.remoteAddress) wsLivePeers.delete(conn.remoteAddress);
            // Drop the green "connected" dot now, before the TTL sweep reaps
            // the registry entry (protocol.md §3).
            pushWsStatus();
        },
    });
    startEncoderAnnouncing(() => encoderInfo(), {
        dryRun: core.config.DRY_RUN,
    });
    // mDNS advertise (protocol.md §3): relays browse for us.
    mdnsAdvertiseStop?.();
    mdnsAdvertiseStop = startMdnsAdvertiser({
        instance: hostname() || "ctrlirl-encoder",
        service: MDNS_ENCODER_SERVICE,
        servicePort: c.wsPort,
        dryRun: core.config.DRY_RUN,
        onAdvertise: (ts) => {
            lastMdnsAnnounceAt = ts;
        },
        buildTxt: (): string[] | null => {
            const info = encoderInfo();
            if (!info) return null;
            const fields = [
                `id=${info.encoderId}`,
                `ip=${info.ip}`,
                `port=${info.wsPort}`,
                `proto=${info.proto}`,
            ];
            if (info.token) fields.push(`tok=${info.token}`);
            return fields;
        },
    });
}

/** Relay WS identity (`relay_id`) → discovered-relay registry host. */
const wsRelayHosts = new Map<string, string>();
/** Registry hosts with a LIVE relay WS (peer IP). The TTL sweep must not
 * reap these: the live channel keeps itself fresh via keepalive, and reaping
 * a connected relay is what caused the sweep→reconnect churn. */
const wsLivePeers = new Set<string>();
/** Registry hosts a WS hello seeded to the *transport* peer IP because no UDP
 * announce had arrived yet (boot race). These offers need a re-key to the
 * canonical announced host once it lands; announced hosts are NOT in this set,
 * so the re-key is idempotent. Stable: `rekeyOffersTo` does not mutate it. */
const wsSeededHosts = new Set<string>();

/**
 * A validated relay → encoder control-channel message (protocol.md §4).
 * Merges the relay's interface state into the discovered-relay registry so
 * `reconcile()` reacts: down/removed endpoints → TUN stopped, added/up →
 * TUN (re)started. The `hello` (full snapshot) replaces the relay's
 * interface list wholesale.
 */
/** Record a relay's full `tunnel` offer set (WS `hello` — replaces prior). */
function setTunnelOffers(host: string, ifaces: CtrlinkRelayIface[]): void {
    const offered = new Map<string, { ip: string; spec: CtrlinkTunnelSpec }>();
    for (const { ip, tunnel } of ifaces) {
        if (tunnel === undefined) continue;
        // A re-announce clears any grace tombstone on this uplink.
        offered.set(tunnel.virtualInterface, { ip, spec: tunnel });
    }
    const offers: {
        ip: string;
        spec: CtrlinkTunnelSpec;
        removedAt?: number;
    }[] = [...offered.values()];
    // Grace: an uplink offered on the previous snapshot but absent from this
    // one (the relay's iface lost its IPv4 / leg went down and was filtered
    // out of the hello) is tombstoned, not dropped — its vif survives until a
    // re-announce lands (clearing the tombstone) or the vif watchdog expires
    // it (tearing the vif down). This is the primary fix for the wwan0 CGNAT
    // flap, which sends a "1 iface" hello that used to wholesale-wipe it.
    for (const prev of tunnelOffers.get(host) ?? []) {
        if (!offered.has(prev.spec.virtualInterface)) {
            offers.push({
                ip: prev.ip,
                spec: prev.spec,
                removedAt: prev.removedAt ?? nowClock(),
            });
        }
    }
    if (offers.length) {
        tunnelOffers.set(host, offers);
        if (offered.size) {
            // At least one live offer → refresh the offered-iface IP set.
            offerIfaceIps.set(
                host,
                new Set(ifaces.map((f) => f.ip).filter(isIpv4Literal)),
            );
        }
        // Only grace tombstones → keep the last known offered-iface IPs.
    } else {
        tunnelOffers.delete(host);
        offerIfaceIps.delete(host);
    }
}

/** Record / drop one `tunnel` offer (WS single-interface event). `grace`
 * (for `interface_down` flaps) tombstones the offer for the grace window
 * instead of dropping it, so the vif survives a brief outage. */
function upsertTunnelOffer(
    host: string,
    iface: CtrlinkRelayIface,
    removed: boolean,
    grace = false,
): void {
    const list = [...(tunnelOffers.get(host) ?? [])];
    // The relay's leg TUN name is `rtltun-<ifname>`; a down/removed event may
    // not re-echo the spec, so derive it from the iface name when absent.
    const vi = iface.tunnel?.virtualInterface ?? `rtltun-${iface.iface_name}`;
    const idx = list.findIndex((e) => e.spec.virtualInterface === vi);
    if (removed) {
        if (idx >= 0) {
            if (grace) {
                // Flap: tombstone the offer; the vif survives the window.
                list[idx] = {
                    ...list[idx],
                    removedAt: list[idx].removedAt ?? nowClock(),
                };
                tunnelOffers.set(host, list);
            } else {
                // Genuine removal: tear the vif down immediately.
                list.splice(idx, 1);
                if (list.length) tunnelOffers.set(host, list);
                else tunnelOffers.delete(host);
            }
        }
    } else if (iface.tunnel) {
        if (idx >= 0) list[idx] = { ip: iface.ip, spec: iface.tunnel };
        else list.push({ ip: iface.ip, spec: iface.tunnel });
        tunnelOffers.set(host, list);
        if (isIpv4Literal(iface.ip)) offerIfaceIps.get(host)?.add(iface.ip);
    }
}

/** Learn the encoder's dedicated-link iface (reaches the relay) once. */
async function learnTunnelTransportDev(relayHost: string): Promise<void> {
    if (tunnelTransportDev !== "eth0" || !relayHost) return;
    try {
        const out = (
            await core.run("ip", ["route", "get", relayHost], true)
        ).trim();
        const dev = routeDev(out);
        if (dev && dev !== "lo") tunnelTransportDev = dev;
    } catch {
        /* keep the default */
    }
}

export function onRelayWsMessage(
    relayId: string | undefined,
    msg: CtrlinkRelayWsMessage,
    /** The relay's WS peer address (encoder-side source IP), if known. */
    remoteAddress?: string,
): void {
    if (!relayId) return; // before the (required) hello — nothing to match
    if (msg.type === "hello") {
        // The announce `host` (IP) and the WS `relay_id` (hostname) describe
        // the SAME relay; the WS channel is the authoritative, newer source,
        // so it owns the registry entry (key = the announce IP if known).
        //
        // Resolve to the relay's CANONICAL announced host, never the WS peer
        // address: the control channel travels over the dedicated relay↔encoder
        // link, whose peer IP is a *transport* address the relay never
        // advertises. Keying the tunnel offers to it would orphan the VIF in
        // the network card (the tunnel's `relayHost` would no longer map to the
        // discovery entry the UI groups by → "No active tunnels"). Match a
        // known relay by identity (hostname / relay_id) OR by an endpoint IP
        // shared with this hello — the relay's own announced uplinks appear in
        // both the hello and the discovery entry, so they are the stable
        // identity. Fall back to the peer IP only when the relay is unknown.
        const helloIps = new Set(
            msg.interfaces.map((f) => f.ip).filter(isIpv4Literal),
        );
        const known = knownRelays().find(
            (r) =>
                r.hostname === relayId ||
                r.host === relayId ||
                helloIps.has(r.host) ||
                r.interfaces.some(
                    (e) => e.address !== "" && helloIps.has(e.address),
                ),
        );
        const host =
            known && isIpv4Literal(known.host)
                ? known.host
                : remoteAddress && isIpv4Literal(remoteAddress)
                  ? remoteAddress
                  : relayId;
        // The channel re-resolved to a different identity (e.g. an early hello
        // landed on the transport peer IP before any announce arrived, and a
        // later hello now matches the announced host): re-key the tunnel
        // offers + relay index under the canonical host so the VIF's `relayId`
        // and `rltun<R>_*` name stay stable and aligned with the UI grouping.
        const prevHost = wsRelayHosts.get(relayId);
        if (prevHost && prevHost !== host) {
            tunnelOffers.delete(prevHost);
            relayIndexes.delete(prevHost);
        }
        // Identity keying: `noteRelay` merges any old IP-keyed duplicate for
        // this relay; this explicit drop covers a STALE entry whose host and
        // hostname both differ from the live channel (relay moved subnets).
        if (known && known.host !== host && known.hostname !== relayId)
            forgetRelay(known.host);
        wsRelayHosts.set(relayId, host);
        // No announced relay matched → this hello landed on the transport
        // peer IP. Mark it so `rekeyTunnelOffersToCanonical` converges the
        // offer to the canonical host when the announce arrives (idempotent:
        // the announced host is never added here).
        if (!known) wsSeededHosts.add(host);
        noteRelay({
            host,
            hostname: relayId,
            interfaces: msg.interfaces.map((f) => ({
                name: f.iface_name,
                address: f.ip,
                listenPort: f.udp_port,
                state: f.state,
            })),
            lastSeen: Date.now(),
        });
        // Publish the green "connected" dot now. A relay re-announcing the
        // SAME interface set over WS leaves the registry shape unchanged, so
        // `noteRelay` alone would not re-sync the network card's flag.
        pushWsStatus();
        // Tunnel offers: record this relay's `tunnel` specs (drive the vif
        // reconcile) + learn the ded-link iface (transport-isolation route
        // destination).
        setTunnelOffers(host, msg.interfaces);
        void learnTunnelTransportDev(host);
        void syncEncoderTunnels();
        return;
    }
    // Keepalive frame (protocol.md §3): proof the channel is live → refresh
    // the TTL (every 5 s; the registry logs once per relay, never per frame).
    if (msg.type === "ping" || msg.type === "pong") {
        const host = wsRelayHosts.get(relayId);
        if (!host) return;
        const relay = knownRelays().find((r) => r.host === host);
        if (relay) noteRelay({ ...relay, lastSeen: Date.now() });
        return;
    }
    // A single-interface event: patch the owning relay's endpoint set
    // (insert on added, drop on removed, replace on up/down).
    const host = wsRelayHosts.get(relayId);
    if (!host) return; // unknown relay (no hello yet)
    const relay = knownRelays().find((r) => r.host === host);
    if (!relay) return;
    const next = [...relay.interfaces];
    const idx = next.findIndex((e) => e.name === msg.iface.iface_name);
    const ep: CtrlinkSharedEndpoint = {
        name: msg.iface.iface_name,
        address: msg.iface.ip,
        listenPort: msg.iface.udp_port,
        state: msg.iface.state,
    };
    if (msg.type === "interface_removed") {
        if (idx >= 0) next.splice(idx, 1);
    } else if (idx >= 0) {
        next[idx] = ep;
    } else {
        next.push(ep);
    }
    noteRelay({
        host,
        hostname: relay.hostname,
        interfaces: next,
        lastSeen: Date.now(),
    });
    // Keep the tunnel offer set in step with the single-interface event, then
    // reconcile the vifs (coalesced no-op when nothing changed).
    upsertTunnelOffer(
        host,
        msg.iface,
        msg.type === "interface_removed" || msg.type === "interface_down",
        msg.type === "interface_down", // grace on a flap; immediate on removal
    );
    void syncEncoderTunnels();
}

// ----------------------------------------------------------------------
// Set config (persist + reconcile when the endpoint set may have changed)
// ----------------------------------------------------------------------
async function setRuntimeConfig(
    patch: Partial<CtrlinkStreamerConfig>,
): Promise<CtrlinkStreamerView> {
    await save(patch);
    // A tunnel / autoRegisterUplink toggle rebuilds the vifs + their SRTLA
    // uplinks. `syncEncoderTunnels()` is best-effort and never blocks.
    void syncEncoderTunnels().catch((e) =>
        core.logEvent("warn", "Relay tunnels", `reconcile failed: ${e}`),
    );
    core.notifyStateChange();
    return view();
}

function view(): CtrlinkStreamerView {
    return {
        running: hasEncoderTunnels(),
        state: runtimeStatus().state,
        config: config(),
        runtime: runtimeStatus(),
        discoveredRelays: knownRelays(),
    };
}

// ----------------------------------------------------------------------
// Registration
// ----------------------------------------------------------------------
const registration: BackendModule<ModuleCore> = {
    kind: "device",
    id: "ctrlink_streamer",
    title: "Relay tunnels",
    /** Runs always on encoders: it must keep listening for relay interface
     * updates and reconciling TUNs without any manual start (spec §7.4). */
    /** TUN IPs register through the network module; relays through its registry. */
    dependencies: ["network"],
    methods: [
        "ctrlink_streamer.status",
        "ctrlink_streamer.getConfig",
        "ctrlink_streamer.setConfig",
        "ctrlink_streamer.encoderInfo",
    ],
    events: [],
    log: logWording,
    /**
     * `modules.configure`: persist the settings-page fields to the module
     * section. The core then restarts the module, so a relay/endpoint change
     * re-reconciles the TUNs (spec §6.3). Only present fields are touched.
     */
    configure(patch, _s) {
        const c = config();
        const next: CtrlinkStreamerConfig = { ...c };
        if (typeof patch.prefixLength === "number")
            next.prefixLength = patch.prefixLength;
        if (typeof patch.mtu === "number") next.mtu = patch.mtu;
        if (typeof patch.keepaliveIntervalMs === "number")
            next.keepaliveIntervalMs = patch.keepaliveIntervalMs;
        if (typeof patch.autoRegisterUplink === "boolean")
            next.autoRegisterUplink = patch.autoRegisterUplink;
        if (typeof patch.tunnel === "boolean") next.tunnel = patch.tunnel;
        if (typeof patch.wireGuard === "boolean")
            next.wireGuard = patch.wireGuard;
        if (typeof patch.runtimeStatusFile === "string")
            next.runtimeStatusFile = patch.runtimeStatusFile;
        if (typeof patch.wsPort === "number") next.wsPort = patch.wsPort;
        if (typeof patch.announceToken === "string")
            next.announceToken = patch.announceToken;
        if (typeof patch.logLevel === "string")
            next.logLevel = patch.logLevel as CtrlinkLogLevel;
        core.state.data.ctrlinkStreamer = next;
    },
    bind(c) {
        core = c;
        uplinks = requireCapability<Uplinks>("network.uplinks");
        ctrlinkReg = requireCapability<CtrlinkRegistry>("network.ctrlink");
    },
    async start(ctx) {
        core = ctx.core;
        offerGraceMs = config().tunnelOfferGraceMs;
        uplinks = requireCapability<Uplinks>("network.uplinks");
        ctrlinkReg = requireCapability<CtrlinkRegistry>("network.ctrlink");
        // Always: listen for relay announces and reconcile the WG vif set, so
        // relay interface updates are picked up without a manual start.
        ensureDiscovery();
        syncRegistry(knownRelays());
        ensureControlPlane();
        // Keep the vifs converging even on a silent transport death (no WS
        // event) — the periodic pass is what rebuilds a not-running vif.
        startVifWatchdog();
        // Build the per-uplink tunnel vifs + register the SRTLA uplinks.
        try {
            await syncEncoderTunnels();
        } catch (e) {
            core.logEvent(
                "warn",
                "Relay tunnels",
                `autostart failed: ${errorMessage(e)}`,
            );
        }
    },
    async stop() {
        stopVifWatchdog();
        stopDiscovering();
        discoveryStarted = false; // allow ensureDiscovery to rebuild on next start
        stopEncoderAnnouncing();
        mdnsBrowseStop?.();
        mdnsBrowseStop = undefined;
        mdnsAdvertiseStop?.();
        mdnsAdvertiseStop = undefined;
        wsServer?.stop(true);
        wsServer = null;
        controlPlaneKey = null; // force a rebuild on the next start/resume
        // Tear down the tunnel vifs + their SRTLA uplink registrations.
        for (const id of [...tunnelUplinkIds.values()]) {
            try {
                await uplinks.remove(id);
            } catch {
                /* already gone */
            }
        }
        tunnelUplinkIds.clear();
        tunnelOffers.clear();
        offerIfaceIps.clear();
        wsSeededHosts.clear();
        relayIndexes.clear(); // fresh first-seen order ⇒ stable 0-based indices
        await stopEncoderTunnels();
    },
    /** Resume the tunnel vifs across process restarts. */
    async resume() {
        if (core) offerGraceMs = config().tunnelOfferGraceMs;
        ensureDiscovery();
        syncRegistry(knownRelays());
        ensureControlPlane();
        // Survive an autostart-driven resume: keep the periodic vif reconcile
        // running so a silently-dead tunnel is rebuilt even without a WS event.
        startVifWatchdog();
        if (!hasEncoderTunnels()) await syncEncoderTunnels();
        return true;
    },
    async dispatch(method: string, p: Params) {
        switch (method) {
            case "ctrlink_streamer.status":
                return view();
            case "ctrlink_streamer.getConfig":
                return { config: config() };
            /** The relay's control-server path queries this for the encoder's
             * IP + WS port after its announce TTL expires (protocol.md §2.1). */
            case "ctrlink_streamer.encoderInfo":
                return encoderInfo();
            case "ctrlink_streamer.setConfig": {
                const patch: Partial<CtrlinkStreamerConfig> = {};
                if (p.prefixLength !== undefined)
                    patch.prefixLength = optionalInt(
                        p,
                        "prefixLength",
                        config().prefixLength,
                        0,
                        32,
                    );
                if (p.mtu !== undefined)
                    patch.mtu = optionalInt(p, "mtu", config().mtu, 1, 65_535);
                if (p.keepaliveIntervalMs !== undefined)
                    patch.keepaliveIntervalMs = optionalInt(
                        p,
                        "keepaliveIntervalMs",
                        config().keepaliveIntervalMs,
                        1,
                        3_600_000,
                    );
                if (p.autoRegisterUplink !== undefined)
                    patch.autoRegisterUplink = requireBoolean(
                        p,
                        "autoRegisterUplink",
                    );
                if (p.tunnel !== undefined)
                    patch.tunnel = requireBoolean(p, "tunnel");
                if (p.wireGuard !== undefined)
                    patch.wireGuard = requireBoolean(p, "wireGuard");
                if (p.runtimeStatusFile !== undefined)
                    patch.runtimeStatusFile = requireString(
                        p,
                        "runtimeStatusFile",
                    );
                if (p.wsPort !== undefined)
                    patch.wsPort = optionalInt(
                        p,
                        "wsPort",
                        config().wsPort,
                        1,
                        65_535,
                    );
                if (p.announceToken !== undefined)
                    patch.announceToken = requireString(p, "announceToken");
                if (p.logLevel !== undefined)
                    patch.logLevel = oneOf(p.logLevel, "logLevel", LOG_LEVELS);
                if (Object.keys(patch).length === 0)
                    throw new ApiError("no config fields provided");
                return setRuntimeConfig(patch);
            }
        }
        throw new Error(`unknown method ${method}`);
    },
    async status() {
        return { state: { ctrlinkStreamer: view() } };
    },
    services: { consumes: ["network.ctrlink", "network.uplinks"] },
};

export default registration;
