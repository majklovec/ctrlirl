/*
 * Ctrlink relay module: the per-interface relay slots that track this
 * machine's LAN interfaces for the Ctrlink transport. The data plane is the
 * plain-UDP↔TUN transport: the relay builds a `rtltun-<if>` TUN netdev + a
 * `udpip` server pump per advertised uplink and the encoder receives each as
 * a virtual uplink with per-tunnel policy routing + NAT. The slots keep the
 * port mapping, discovery and WS roles the encoder needs.
 *
 * This module is the relay-box side of the Ctrlink transport. It enumerates
 * the machine's eligible network interfaces (via the `network.interfaces`
 * capability, filtered by the `interfaceAllow` / `interfaceIgnore` config),
 * and for each one keeps a relay slot for that interface's IP. It owns no TUN
 * beyond the `rtltun-<if>` netdevs and no config file beyond
 * `ctx.state.ctrlink`: the relay IDs live in `ctx.state.ctrlink.relayIds` and
 * the runtime status is written to `runtimeStatusFile` on every state change.
 *
 * Protocol (TODO/protocol.md):
 *  - §1  one relay slot per uplink interface; ports allocated from
 *      `listenPortBase` by a persisted HIGH-WATER-MARK allocator
 *      (`ctx.state.ctrlink.portMap`): adding an interface never reindexes
 *      existing ports, a removed interface frees its slot, and a downed
 *      interface keeps its mapping (marked `state: "down"`).
 *  - §2  the relay discovers ENCODERS: it listens for the encoder's UDP
 *      announces (id, IP, WebSocket port, optional token) on the discovery
 *      port, and may also ask the control server for registered encoders.
 *  - §3–§5  for every discovered encoder the relay connects to the
 *      encoder's WebSocket server as a CLIENT, sends its identity, the
 *      protocol version and the full uplink interface list (interface IP +
 *      UDP port + tunnel offer), and propagates `interface_added` /
 *      `interface_removed` / `interface_up` / `interface_down` events; after
 *      every reconnect it re-sends a full snapshot.
 */

import { statSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
    applyLegPlan,
    applyVifPlan,
    type CommandRunner,
    createUdpRelay,
    deleteTun,
    detectFirewallBackend,
    iptablesToNft,
    type LegPlan,
    nftBaseCommands,
    type RelaySocketFactory,
    removeLegPlan,
    removeVifPlan,
    type TunFactory,
    type UdpRelay,
} from "@ctrlirl/udp-relay";
import { requireCapability } from "@shared/capabilities";
import type { BackendModule, Params } from "@shared/contracts/backend_module";
import type {
    LedControl,
    LedStateName,
    NetworkInterfaces,
} from "@shared/contracts/module_capabilities";
import {
    CTRLINK_ANNOUNCE_INTERVAL_MS,
    CTRLINK_DISCOVERY_PORT,
    CTRLINK_RELAY_WS_PROTOCOL,
    type CtrlinkAnnounce,
    type CtrlinkDiscoveredEncoder,
    type CtrlinkRelayIface,
    type CtrlinkRelayIfaceEventType,
    type CtrlinkRelayWsMessage,
} from "@shared/ctrlink_discovery";
import {
    MDNS_ENCODER_SERVICE,
    MDNS_RELAY_SERVICE,
    type MdnsFound,
    startMdnsAdvertiser,
    startMdnsBrowser,
} from "@shared/ctrlink_mdns";
import { sectionLogger } from "@shared/logger";
import type { GaugeHandle } from "@shared/metrics/index";
import {
    ApiError,
    optionalStringList,
    requireBoolean,
    requireHost,
} from "@shared/params";
import { errorMessage } from "@shared/util";
import type { ModuleCore } from "../../backend/module_core";
import {
    knownEncoders,
    lastUdpAnnounceAt,
    noteEncoder,
    startAnnouncing,
    startListeningForEncoders,
    stopAnnouncing,
    stopListeningForEncoders,
    sweepEncoders,
} from "./discovery";
import {
    advertisedInterfaces as filterAdvertisedInterfaces,
    eligibleInterfaces as filterEligibleInterfaces,
    ifaceAddress as getIfaceAddress,
    nameEligible,
} from "./interfaces";
import logWording from "./log";

const log = sectionLogger("ctrlink_relay");

import { routeDev, routeOnLink } from "@shared/ip_route";
import { createRelayRateSampler } from "./rate_sampler";
import { carrierUp, ifaceNetdevExists, linkSpeed } from "./sysfs";
import type {
    CtrlinkRelayConfig,
    CtrlinkRelayFailure,
    CtrlinkRelayState,
    CtrlinkRuntimeStatus,
} from "./types";
import {
    clearUplinkLeg,
    configureRelayTunnels,
    encoderVifIp,
    legTunFor,
    noteUplinkLeg,
    type RelayUplink,
    reconcileRelayTunnelsNow,
    relayTunnelSpecFor,
    relayVifIp,
    stopRelayTunnels,
    uplinkSlot,
} from "./udpip";

export { carrierUp, setSysfsNetForTest } from "./sysfs";

// ----------------------------------------------------------------------
// Config (the `ctx.state.ctrlink` slice)
// ----------------------------------------------------------------------
const DEFAULTS: Omit<
    Required<Omit<CtrlinkRelayConfig, "wireGuard">>,
    "interfaceNameOverrides" | "portMap"
> & {
    interfaceNameOverrides: Record<string, string>;
    portMap: Record<string, number>;
} = {
    enabled: false,
    nat: true,
    // The UDP IP tunnel is the default (and only) transport.
    tunnel: true,
    announceHost: "",
    listenPortBase: 4000,
    interfaceAllow: [],
    interfaceIgnore: ["docker.*", "veth.*"],
    interfaceNameOverrides: {},
    runtimeStatusFile: join(tmpdir(), "ctrlink-status.json"),
    logLevel: "info",
    portMap: {},
    tunnelOfferGraceMs: 30_000,
};

let core: ModuleCore;

/**
 * Board LEDs via the led module's capability (no-op when the module is not
 * loaded — a box without the module keeps working).
 */
const ledState = (state: LedStateName): void => {
    if (!core.hasCapability("led.control")) return;
    try {
        core.requireCapability<LedControl>("led.control").setState(state);
    } catch (e) {
        // LEDs are cosmetic: the relay must work even when they fail.
        core.logEvent(
            "warn",
            "CTRlink",
            `LED update failed: ${errorMessage(e)}`,
        );
    }
};

let netIfaces: NetworkInterfaces;
let netUnsub: (() => void) | undefined;
/** TTL sweeper for the encoder registry (drops encoders we stopped hearing). */
let encoderSweep: ReturnType<typeof setInterval> | undefined;
let encoderSweepBusy = false;
/** Timestamp of the last control-server encoder lookup. */
let lastControlServerCheck = 0;
/** mDNS advertiser (relay service) / browser (encoder service) stop handles. */
let mdnsBrowseStop: (() => void) | undefined;
let mdnsAdvertiseStop: (() => void) | undefined;
/** Epoch ms of the last mDNS re-advertise (this relay's own record). The
 * UDP one lives in `discovery.lastUdpAnnounceAt()`; the WS one is the last
 * control-channel snapshot (hello) sent. All three surface on the card. */
let lastMdnsAnnounceAt: number | undefined;
let lastWsAdvertiseAt: number | undefined;

/** The running per-interface relays, keyed by interface name. */
const relays = new Map<string, UdpRelay>();
const rateSampler = createRelayRateSampler(relays);

/**
 * Interfaces marked DOWN (present in the mapping, no live relay): their port
 * mapping is kept (protocol.md §1) and the encoder is told `interface_down`.
 * `reason` distinguishes "downed" (no IP / no carrier) from "failed" (the
 * relay socket could not be bound, e.g. port in use).
 */
const downIfaces = new Map<string, { reason?: string }>();
/** The last interface address each relay was created for (hotplug detection). */
const lastIfaceAddr = new Map<string, string>();
/**
 * Relay interfaces that sit on a known encoder's own segment (the kernel
 * routes to the encoder on-link, no gateway): that encoder reaches the
 * relay through them directly, so the relay must not advertise them — the
 * encoder uses such a path as a plain direct uplink, not a tunnel.
 * Kept fresh by `refreshDirectIfaces()`.
 */
const directIfaces = new Set<string>();
/** Interfaces that failed to start (name → reason), surfaced in status/card. */
const failures = new Map<string, string>();

type ResolvedConfig = Omit<
    Required<Omit<CtrlinkRelayConfig, "wireGuard">>,
    "interfaceNameOverrides" | "portMap"
> & {
    /** Compat alias (read-only); kept optional in the resolved shape. */
    wireGuard?: boolean;
    interfaceNameOverrides: Record<string, string>;
    portMap: Record<string, number>;
};

/** Read the merged config slice (defaults backfilled on first read). */
function config(): ResolvedConfig {
    const raw = (core.state.data.ctrlink ?? {}) as Partial<CtrlinkRelayConfig>;
    const portMap: Record<string, number> = {};
    for (const [name, port] of Object.entries(raw.portMap ?? {}))
        if (Number.isInteger(port) && port >= 1 && port <= 65_535)
            portMap[name] = port;
    return {
        enabled: raw.enabled ?? DEFAULTS.enabled,
        nat: raw.nat ?? DEFAULTS.nat,
        // Compat alias: `tunnel` replaces `wireGuard`; read `tunnel ?? wireGuard`.
        tunnel: raw.tunnel ?? raw.wireGuard ?? DEFAULTS.tunnel,
        announceHost: raw.announceHost ?? DEFAULTS.announceHost,
        listenPortBase: raw.listenPortBase ?? DEFAULTS.listenPortBase,
        interfaceAllow: raw.interfaceAllow ?? DEFAULTS.interfaceAllow,
        interfaceIgnore: raw.interfaceIgnore ?? DEFAULTS.interfaceIgnore,
        interfaceNameOverrides:
            raw.interfaceNameOverrides ?? DEFAULTS.interfaceNameOverrides,
        runtimeStatusFile: raw.runtimeStatusFile ?? DEFAULTS.runtimeStatusFile,
        logLevel: raw.logLevel ?? DEFAULTS.logLevel,
        tunnelOfferGraceMs:
            raw.tunnelOfferGraceMs ?? DEFAULTS.tunnelOfferGraceMs,
        portMap,
    };
}

/** Persist the full config slice (for a stable state file). */
function saveConfig(
    patch: Partial<CtrlinkRelayConfig>,
): ReturnType<typeof config> {
    const next = { ...config(), ...patch };
    core.state.data.ctrlink = {
        ...next,
        relayIds: (core.state.data.ctrlink as Record<string, unknown>)
            ?.relayIds as Record<string, string> | undefined,
    };
    core.saveState();
    return next;
}

export function eligibleInterfaces(
    ifaces: Array<{ name: string; addresses: string[] }>,
    cfg: ResolvedConfig,
): string[] {
    return filterEligibleInterfaces(ifaces, cfg);
}

/**
 * The interfaces this relay advertises: the eligible set minus the
 * directly-connected ones (`directIfaces`). An encoder on the same segment
 * as one of those uses it as a plain direct uplink — tunneling the segment
 * back through the relay would be a L2 loop, so those never reach an
 * encoder (announce, WS snapshot/events, status).
 */
export function advertisedInterfaces(
    ifaces: Array<{ name: string; addresses: string[] }>,
    cfg: ReturnType<typeof config>,
): string[] {
    return filterAdvertisedInterfaces(ifaces, cfg, directIfaces);
}

/**
 * Refresh `directIfaces`: for each discovered encoder IP, `ip route get
 * <ip>` shows the egress `dev`; when there is no `via` gateway the
 * destination is on-link (same segment as that relay interface), i.e. that
 * interface is directly connected to the encoder. The lookup is read-only;
 * on any failure the previous mapping is kept (an unresolvable encoder IP
 * simply classifies no interface).
 */
export async function refreshDirectIfaces(): Promise<void> {
    try {
        const next = new Set<string>();
        let sawEncoder = false;
        for (const e of knownEncoders()) {
            if (!e.ip) continue;
            sawEncoder = true;
            const out = await core.run("ip", ["route", "get", e.ip], true);
            const dev = routeDev(out);
            if (dev && routeOnLink(out)) next.add(dev);
        }
        // No encoder currently known (all TTL-expired) — keep the previous
        // mapping. Collapsing to an empty set would let a directly-connected
        // interface leak back into the advertise during the expiry window,
        // and the encoder would rebuild a redundant tunnel over it.
        if (!sawEncoder) return;
        const prev = [...directIfaces].join(",");
        directIfaces.clear();
        for (const name of next) directIfaces.add(name);
        if (prev !== [...directIfaces].join(","))
            log.info(
                `directly-connected ifaces: [${[...directIfaces].join(", ")}]`,
            );
    } catch {
        /* core unbound / lookup failed — keep the previous mapping */
    }
}

/** The interface address a relay should bind to (first IPv4, or the override). */
function ifaceAddress(
    name: string,
    ifaces: Array<{ name: string; addresses: string[] }>,
    cfg: ReturnType<typeof config> = config(),
): string | undefined {
    return getIfaceAddress(name, ifaces, cfg);
}

// ----------------------------------------------------------------------
// Port allocator (protocol.md §1: high-water mark, stable mappings)
// ----------------------------------------------------------------------
/**
 * Resolve `name`'s UDP port. A persisted mapping always wins — adding
 * interfaces never reindexes existing ports and a downed interface keeps its
 * port. A NEW interface receives `highest_assigned_port + 1` (the port
 * high-water mark; `listenPortBase` seeds the very first allocation) and the
 * mapping is persisted immediately.
 */
export function allocatePort(name: string): number {
    const cfg = config();
    const existing = cfg.portMap[name];
    if (existing !== undefined) return existing;
    const ports = Object.values(cfg.portMap);
    const highWater =
        ports.length > 0 ? Math.max(...ports) : cfg.listenPortBase - 1;
    let port = highWater + 1;
    // Defense against a corrupted map: never hand out a taken port.
    while (ports.includes(port)) port += 1;
    if (port > 65_535)
        throw new ApiError(
            `no free relay port for ${name} (high water ${highWater})`,
            409,
        );
    saveConfig({ portMap: { ...cfg.portMap, [name]: port } });
    return port;
}

/** Free a removed interface's port mapping (the other mappings stay put). */
export function freePort(name: string): void {
    const cfg = config();
    if (cfg.portMap[name] === undefined) return;
    const next = { ...cfg.portMap };
    delete next[name];
    saveConfig({ portMap: next });
}

// ----------------------------------------------------------------------
// Runtime status (the status file + the `ctrlink_relay.status` RPC)
// ----------------------------------------------------------------------
/**
 * The LAN IP this relay advertises to encoders: the manual `announceHost`
 * override if set, else the auto-detected address (the first running relay's
 * bound address, else the first eligible interface). Empty when there is
 * nothing to advertise.
 */
export function effectiveAnnounceHost(): string {
    const cfg = config();
    const manual = cfg.announceHost.trim();
    if (manual) return manual;
    const ifaces = netIfaces?.list() ?? [];
    const auto =
        [...relays.values()][0]?.interfaceAddress ??
        advertisedInterfaces(ifaces, cfg)
            .map((name) => ifaceAddress(name, ifaces, cfg))
            .find(Boolean);
    return auto ?? "";
}

/**
 * The relay's uplink interfaces as reported to the encoder (protocol.md
 * §3/§4): name, the interface's own IP (the address the encoder dials), the
 * allocated UDP port, and the up/down state. `uplink: true` marks every
 * entry (this list IS the relay's uplink set).
 */
export function relayIfaceList(): CtrlinkRelayIface[] {
    const cfg = config();
    const ifaces = netIfaces?.list() ?? [];
    return advertisedInterfaces(ifaces, cfg).map((name) => {
        const port = allocatePort(name);
        const i: CtrlinkRelayIface = {
            iface_name: name,
            ip: ifaceAddress(name, ifaces, cfg) ?? "",
            udp_port: port,
            state: relays.has(name) ? ("up" as const) : ("down" as const),
            uplink: true,
        };
        // Tunnel offer: when the relay has a leg up for this uplink, advertise
        // it (with the leg's UDP port) so the encoder builds a tunnel vif
        // (full Internet).
        const tunnel = relayTunnelSpecFor(name, port);
        if (tunnel) i.tunnel = tunnel;
        return i;
    });
}

// --- Kernel command runner (ip / iptables / sysctl) ------------------------
/**
 * The one place the transport's kernel commands get issued: every `ip` /
 * `iptables` / `sysctl` run is a `CommandRunner` (tests inject a no-op
 * recorder; production elevates through `sudo -n`). Kept at a single seam.
 *
 * On a nftables-only box (recent Ubuntu/Armbian images ship no `iptables`
 * binary at all) the raw sudo adapter made every FORWARD/MASQUERADE step of
 * the leg plans fail — silently under the del/add tolerance — so the tunnels
 * flowed without NAT and nothing ever came back ("registered tunnel, 0%
 * ping"). The production runner therefore TRANSLATES the iptables-shaped
 * steps to native `nft` rules in the module-owned `ctrlirl` table.
 */
let commandRunnerOverride: CommandRunner | null = null;
let cachedRunner: CommandRunner | null = null;

/** Inject a custom kernel runner (tests). `null` restores the sudo adapter. */
export function setCommandRunner(r: CommandRunner | null): void {
    commandRunnerOverride = r;
    cachedRunner = null;
}

/** The sudo-elevated primitive every production runner is built on. */
const sudoRun: CommandRunner = (cmd, ...args) =>
    core.run("/usr/bin/sudo", ["-n", cmd, ...args], true).then(
        (stdout): CommandResult => ({ stdout, exitCode: 0 }),
        (err: unknown): CommandResult => ({
            stdout: "",
            exitCode: 1,
            error: errorMessage(err),
        }),
    );

/**
 * Resolve the active runner (cached; a fresh `core.run`-based sudo adapter).
 *
 * The leg/vif plans are written for the `iptables` compat tool. On a
 * nftables-only box (no `iptables` binary at all — recent Ubuntu/Armbian
 * images) every FORWARD/MASQUERADE step would silently fail under the del/add
 * tolerance and the tunnels would flow without NAT (nothing comes back —
 * "registered tunnel, 0% ping"). For those boxes the runner is WRAPPED: the
 * iptables-shaped steps are translated to `nft` set-element ops in the
 * module-owned `ctrlirl` table (`iptablesToNft`), and the one-time native
 * declarations (`nftBaseCommands`) are applied before the first leg plan.
 * The backend is probed lazily on the first iptables call and cached.
 */
function runner(): CommandRunner {
    if (commandRunnerOverride) return commandRunnerOverride;
    if (!cachedRunner) cachedRunner = productionRunner();
    return cachedRunner;
}

type CommandResult = { stdout: string; exitCode: number; error?: string };

/** The production runner: transparent iptables→nft translation when the host
 * has no iptables binary. */
function productionRunner(): CommandRunner {
    /** `undefined` = not probed; a promise once probing started. */
    let backend: Promise<"iptables" | "nft"> | undefined;
    let nftBaseApplied = false;
    const detect = (): Promise<"iptables" | "nft"> => {
        // Filesystem probe (no sudo needed for an existence check, no PATH
        // dependency): the sudo runner swallows exit codes, so the probe must
        // answer definitively. `iptables` and `nft` both live under the sbin
        // dirs on every supported image.
        backend ??= detectFirewallBackend(sudoRun, (name) => {
            for (const dir of ["/usr/sbin", "/sbin", "/usr/bin", "/bin"]) {
                const path = join(dir, name);
                // `throwIfNoEntry: false` → statSync returns `undefined` for a
                // missing file (it does NOT throw), so check the result.
                if (statSync(path, { throwIfNoEntry: false }) !== undefined)
                    return path;
            }
            return null;
        });
        return backend;
    };
    /** Apply the native table/set/rule declarations (nft backend only). */
    const ensureNftBase = async (): Promise<void> => {
        if (nftBaseApplied) return;
        nftBaseApplied = true;
        for (const cmd of nftBaseCommands()) {
            await sudoRun(...cmd); // best effort; re-runs are harmless errors
        }
    };
    return async (cmd, ...args) => {
        if (cmd !== "iptables") return sudoRun(cmd, ...args);
        const fw = await detect();
        if (fw === "iptables") return sudoRun(cmd, ...args);
        await ensureNftBase();
        const nft = iptablesToNft(cmd, args);
        if (!nft) return sudoRun(cmd, ...args);
        let result: CommandResult = { stdout: "", exitCode: 0 };
        for (const translated of nft) result = await sudoRun(...translated);
        return result;
    };
}

/** Guard so the tunnel module is wired exactly once (module start). */
/**
 * Wire the plain-UDP↔TUN transport (module start, and on every tunnel/`tunnel`
 * config change). Idempotent — it only rebinds module state, so it MUST run
 * on every call: a "configure once" latch froze the bind (e.g. a disabled
 * module start's `enabled:false`) permanently, after which `hello`/announce
 * stopped carrying tunnel offers until a process restart — while the legs
 * kept running and the status still showed them up. The relay's outer
 * endpoint on the dedicated link is the advertised (`announceHost`) IP — the
 * encoder dials `<this>:<per-uplink port>` per tunnel (the outer UDP always
 * leaves over the dedicated relay↔encoder link).
 */
/**
 * The relay's tunnel outer endpoint (the address the encoder dials per
 * uplink). The outer UDP always leaves over the dedicated relay↔encoder
 * link, so this is the relay's address on the DIRECTLY-CONNECTED interface
 * (where the encoder reached us) — not an uplink. A manual `announceHost`
 * overrides; with no encoder discovered yet we fall back to the advertised
 * host so the spec's `endpoint` is never empty. Evaluated live on every
 * snapshot (the ded-link address is only known after discovery and can
 * change).
 */
function tunnelTransportOuterIp(): string {
    const cfg = config();
    const manual = cfg.announceHost.trim();
    if (manual) return manual;
    const ifaces = netIfaces?.list() ?? [];
    for (const name of directIfaces) {
        const addr = ifaceAddress(name, ifaces, cfg);
        if (addr) return addr;
    }
    return effectiveAnnounceHost();
}

function configureRelayTunnelsNow(): void {
    const cfg = config();
    configureRelayTunnels({
        enabled: (cfg.tunnel ?? true) && cfg.enabled,
        // A live getter: the ded-link address is discovered at runtime and
        // `relayTunnelSpecFor` resolves it on every snapshot.
        transportOuterIp: tunnelTransportOuterIp,
        tunnelOfferGraceMs: cfg.tunnelOfferGraceMs,
        // Namespace the vif address space by the relay's identity so bonded
        // relays exposing the same uplink don't hand the encoder colliding
        // `10.*.<slot+1>.x` vif IPs.
        relayNamespace: RELAY_ID,
    });
}

/** Serialize tunnel reconciles on a tail promise so passes cannot overlap: an
 * unserialized pass whose `refreshDirectIfaces` ran before the encoder was
 * known would compute the uplink set from an empty `directIfaces` and rebuild
 * a `rtltun-<dedlink>` tunnel-over-the-tunnel after a correct pass removed it.
 * Chaining them guarantees the final state always reflects the newest
 * `directIfaces`. */
let tunnelReconcileTail: Promise<void> = Promise.resolve();
function reconcileTunnelsNow(): void {
    tunnelReconcileTail = tunnelReconcileTail.then(async () => {
        try {
            // Refresh the direct-link set FIRST — the single authoritative
            // ordering point.
            await refreshDirectIfaces();
            // No encoder known → tear down all tunnel devices (nothing to
            // tunnel to, and leftovers like rtltun-<dedlink> are useless).
            if (knownEncoders().length === 0) {
                await reconcileRelayTunnelsNow([]);
                return;
            }
            const ifaces = netIfaces?.list() ?? [];
            // The server pump binds the ded-link IP (a live getter on the udpip
            // module), so each uplink is just its name (egress dev). The ded-link
            // itself is excluded (`directIfaces`) — never tunnel the direct link.
            const uplinks: RelayUplink[] = advertisedInterfaces(
                ifaces,
                config(),
            )
                .filter((n) => !directIfaces.has(n))
                .map((n) => ({ uplink: n }));
            await reconcileRelayTunnelsNow(uplinks);
        } catch {
            // Never break the reconciliation chain.
        }
    });
}

function buildStatus(): CtrlinkRuntimeStatus {
    const cfg = config();
    const ifaces = netIfaces?.list() ?? [];
    const availableInterfaces = advertisedInterfaces(ifaces, cfg).map(
        (name) => {
            const rate = rateSampler.get(name);
            return {
                name,
                address: ifaceAddress(name, ifaces, cfg) ?? "",
                // High-water-mark mapping (protocol.md §1) — never base+index.
                listenPort: allocatePort(name),
                state: relays.has(name) ? ("up" as const) : ("down" as const),
                speed: linkSpeed(name),
                // The REAL relayed throughput (bytes/sec), sampled live — this is
                // what the card shows, not the negotiated `speed` above.
                rxBytesPerSec: rate?.rxBytesPerSec,
                txBytesPerSec: rate?.txBytesPerSec,
            };
        },
    );
    const relaysArr = [...relays.entries()].map(([name, relay]) => {
        const st = relay.stats();
        return {
            interfaceName: name,
            interfaceAddress: relay.interfaceAddress,
            stats: {
                encRxPackets: st.encRxPackets,
                encTxPackets: st.encTxPackets,
                lastEncoderSeen: st.lastEncoderSeen,
            },
        };
    });
    const downList = [...downIfaces.keys()].filter((name) =>
        availableInterfaces.some((i) => i.name === name),
    );
    // The encoders this relay learned about, each with its per-path
    // last-discovery stamps and the live state of the control-channel
    // WebSocket to it (the card shows the relay→encoder links).
    const encoders = knownEncoders().map((e) => {
        const ch = encoderChannels.get(e.encoderId);
        return {
            id: e.encoderId,
            connected: !!ch && ch.ws.readyState === WebSocket.OPEN,
            discoveredAt: { ...e.discoveredAt },
            lastSeen: e.lastSeen,
        };
    });
    return {
        connected: relays.size > 0,
        announceHost: effectiveAnnounceHost(),
        availableInterfaces,
        relays: relaysArr,
        downInterfaces: downList,
        failures: [...failures.entries()].map(([interfaceName, reason]) => ({
            interfaceName,
            reason,
        })),
        lastMdnsAnnounceAt,
        lastUdpAnnounceAt: lastUdpAnnounceAt(),
        lastWsAdvertiseAt,
        encoders,
    };
}

/**
 * The discoverable payload this relay broadcasts to encoders (UDP broadcast
 * on the well-known discovery port). Returns null when there is nothing to
 * offer (no eligible interfaces), so the announce tick is skipped.
 */
export function announcePayload(): CtrlinkAnnounce | null {
    const cfg = config();
    const ifaces = buildStatus().availableInterfaces;
    if (ifaces.length === 0) return null;
    // The announced relay identity: manual override if set, else the
    // auto-detected LAN address (the first eligible interface).
    const host = effectiveAnnounceHost() || ifaces[0].address;
    if (!host) return null;
    // A manual announceHost covers every tunnel (NATted / interconnect-only
    // NIC). In auto mode the encoder dials each interface's OWN IP
    // (protocol.md §3/§5: "the IP address is the address of the relay
    // interface that the encoder should use to reach the relay").
    const perIfaceAddress = cfg.announceHost.trim() === "";
    return {
        v: 1,
        host,
        hostname: hostname(),
        interfaces: ifaces.map((i) => ({
            name: i.name,
            address: perIfaceAddress ? i.address || host : host,
            listenPort: i.listenPort,
            // Down paths stay advertised (port kept) so the encoder keeps the
            // mapping and reuses it when the path returns (protocol.md §1/§5).
            state: i.state,
        })),
        ts: Date.now(),
    };
}

/** Write the runtime status file (best-effort, never throws). */
async function writeStatusFile(): Promise<void> {
    const cfg = config();
    try {
        const status = buildStatus();
        await core.writeFileAtomic(
            cfg.runtimeStatusFile,
            JSON.stringify(status, null, 2),
        );
    } catch (e) {
        core.logEvent("warn", "Relay", `status file: ${errorMessage(e)}`);
    }
}

// ----------------------------------------------------------------------
// Relay lifecycle
// ----------------------------------------------------------------------
/**
 * Inject the per-interface TUN device / UDP socket (tests run without
 * CAP_NET_ADMIN and supply mocks). Production leaves these undefined → the
 * relay opens real TUNs and sockets. The setters are exported only so the test
 * module can override them (the bindings are not exported for assignment).
 */
let tunFactoryOverride: TunFactory | undefined;
let socketFactoryOverride: RelaySocketFactory | undefined;
export function setRelayTunFactory(factory: TunFactory | undefined): void {
    tunFactoryOverride = factory;
}
export function setRelaySocketFactory(
    factory: RelaySocketFactory | undefined,
): void {
    socketFactoryOverride = factory;
}

/**
 * Discover the default-route gateway reachable via `uplink`
 * (`ip -o -4 route show default` → `default via <gw> dev <uplink>`), used as the
 * leg's NAT source so the egress upstream can route replies back. Best-effort:
 * undefined when it can't be resolved (tests, no gateway on that iface).
 */
async function uplinkGateway(uplink: string): Promise<string | undefined> {
    try {
        const { stdout } = await runner()(
            "ip",
            "-o",
            "-4",
            "route",
            "show",
            "default",
        );
        for (const m of stdout.matchAll(/default via (\S+) dev (\S+)/g)) {
            if (m[2] === uplink) return m[1];
        }
    } catch {
        /* no default route via this iface */
    }
    return undefined;
}

async function startRelay(
    name: string,
    addr: string,
    listenPort: number,
): Promise<UdpRelay> {
    const slot = uplinkSlot(name);
    const tun = legTunFor(name);
    const legPlan: LegPlan = {
        slot,
        tun,
        uplinkIface: name,
        uplinkGateway: await uplinkGateway(name),
        nat: config().nat,
    };
    // Provision the kernel side (TUN link, uplink route, NAT) before wiring the
    // leg's socket: the relay opens the TUN by name and the routes steer its /32
    // vif traffic out the uplink.
    await applyLegPlan(runner(), legPlan);
    const relay = await createUdpRelay({
        interfaceName: name,
        listenPort,
        interfaceAddress: addr,
        vifIp: relayVifIp(name),
        tunName: tun,
        runCommand: runner(),
        tunFactory: tunFactoryOverride,
        socketFactory: socketFactoryOverride,
        // When the encoder's /32 vif learns through this leg, install the
        // FORWARD-path route (dedicated table) so the host can egress packets
        // sourced by the encoder vif, plus the SNAT rule (nat on).
        onEncoderVifLearned: (vifIp) => {
            void applyVifPlan(runner(), legPlan, vifIp);
        },
    });
    await relay.start();
    relays.set(name, relay);
    lastIfaceAddr.set(name, addr);
    failures.delete(name);
    noteUplinkLeg(name);
    // A fresh dial (or a return after a CGNAT rotation) may carry a NEW
    // external address — clear the leg's stale conntrack translation as soon
    // as the data plane is up, before the first encoder packet hits it.
    void flushLegConntrack(name).catch(() => {});
    return relay;
}

async function stopRelay(name: string): Promise<void> {
    const relay = relays.get(name);
    if (!relay) return;
    await relay.stop();
    relays.delete(name);
    rateSampler.remove(name);
    lastIfaceAddr.delete(name);
    failures.delete(name);
    downIfaces.delete(name);
    clearUplinkLeg(name);
    // Best-effort kernel teardown (never throws — the relay is already stopped).
    const legPlan: LegPlan = {
        slot: uplinkSlot(name),
        tun: legTunFor(name),
        uplinkIface: name,
        uplinkGateway: await uplinkGateway(name),
        nat: config().nat,
    };
    void removeVifPlan(runner(), legPlan, encoderVifIp(name)).catch(() => {});
    void removeLegPlan(runner(), legPlan).catch(() => {});
    // `relay.stop()` closed the TUN fd, but that does not always make the
    // kernel drop the netdev (the libuv read poller can keep a reference), so a
    // removed uplink would leave a stale `rtltun_<iface>` behind. Force it with
    // the same belt-and-braces `ip link del` the encoder applies on stop.
    void deleteTun(legPlan.tun).catch(() => {});
}

/**
 * Drop the stale nf_conntrack MASQUERADE entries of one leg. When the carrier
 * rotates the modem's external CGNAT IPv4 address (Vodafone CZ does it
 * ~every 30 minutes), the kernel's conntrack keeps translating the encoder's
 * (10.200.<slot+1>.2) packets under the OLD external 5-tuple — the new
 * external address's entries only appear once the stale ones expire, and
 * `srtla_rec` rejects the in-between packets. Deleting the leg's entries
 * forces a clean retranslation under the new address immediately.
 *
 * Best effort: the `conntrack` CLI is not guaranteed (the install spec
 * declares it, but a hand-built box may lack it) and it exits non-zero both
 * when missing AND when no entries match — both are acceptable outcomes.
 */
async function flushLegConntrack(uplink: string): Promise<void> {
    try {
        const { stdout } = await runner()(
            "conntrack",
            "-D",
            "-s",
            encoderVifIp(uplink),
        );
        const deleted = Number(stdout.trim());
        if (!Number.isFinite(deleted)) return;
        log.info(
            deleted > 0
                ? `cleared ${deleted} stale conntrack entr${deleted === 1 ? "y" : "ies"} for the ${uplink} leg`
                : `no stale conntrack entries for the ${uplink} leg`,
        );
    } catch {
        // No conntrack CLI / kernel module — the 30-minute boundary degrades
        // to the pre-flush behavior (carrier timer expiry), nothing else to do.
    }
}

/**
 * Interfaces this relay has OFFERED before: ever mapped a port, or ever ran a
 * relay. Drives which `interface_added` / `interface_removed` events fire —
 * an interface first announced for the snapshot is not re-announced as
 * "added" (protocol.md §4).
 */
const seenIfaces = new Set<string>();
function markSeen(name: string): void {
    seenIfaces.add(name);
}

/**
 * True once the startup snapshot sync has run. Interfaces first seen in that
 * sync are announced silently — they go out in the WS `hello` snapshot
 * (protocol.md §4). An interface that appears LATER (hotplug, a new segment
 * coming up with the relay already running) is a real change and must reach
 * the connected encoders as `interface_added` immediately. `start()`/`stop()`
 * reset the flag so every module lifetime begins with a silent snapshot.
 */
let runtimeSync = false;

/** Rebuild the "seen" set after a process restart (from persisted mappings).
 * Exported for tests (to reset the history between cases). */
export function reseedSeen(): void {
    seenIfaces.clear();
    for (const name of Object.keys(config().portMap)) seenIfaces.add(name);
}

const ifaceInfo = (
    name: string,
    ifaces: Array<{ name: string; addresses: string[] }>,
): { addr: string; port: number } => ({
    addr: ifaceAddress(name, ifaces) ?? "",
    port: allocatePort(name),
});

/**
 * The `tunnel` offer for a LIVE uplink, attached to the single-interface
 * `interface_added` / `interface_up` events. The relay's leg (and thus its
 * `upUplinks` slot) is up by the time these events are emitted — `startRelay`
 * has already run — so the spec is available. Without it the encoder's
 * `upsertTunnelOffer` has nothing to build from and the hot-plugged uplink's
 * `rltun<R>_<if>` vif is not created until a later full `hello` resnapshot
 * happens to carry it. Carrying the spec here makes the vif appear
 * immediately, from the event itself.
 */
function liveIfaceEventIface(
    name: string,
    addr: string,
    port: number,
    state: "up" | "down",
): CtrlinkRelayIface {
    const iface: CtrlinkRelayIface = {
        iface_name: name,
        ip: addr,
        udp_port: port,
        state,
        uplink: true,
    };
    const tunnel = relayTunnelSpecFor(name, port);
    if (tunnel) iface.tunnel = tunnel;
    return iface;
}

/**
 * Bring every eligible interface's relay up to the current config. Idempotent.
 * A per-interface failure is logged and does not stop the others.
 *
 * Port and state semantics (protocol.md §1/§4):
 *  - ports come from the persisted high-water-mark mapping (`allocatePort`)
 *    — an added interface never reindexes the existing ones;
 *  - an ABSENT interface that was offered before is removed (mapping freed,
 *    `interface_removed`);
 *  - a PRESENT interface with no usable path (no IPv4, carrier down, or a
 *    failed bind) is marked DOWN — its mapping is kept, `interface_down`;
 *  - a DOWN interface whose path returned is started on its KEEP port and
 *    reported `interface_up`;
 *  - an interface first seen in the STARTUP snapshot sync is started silently
 *    (it goes out in the WS snapshot / announce, not as `interface_added`);
 *    one that appears later at runtime is reported `interface_added` so the
 *    connected encoders learn about it immediately.
 *
 * The emitted events are returned (and must be forwarded to the connected
 * encoders by the caller — see `startEncoderChannels`).
 */
export async function syncRelays(rollbackOnFailure = false): Promise<{
    started: string[];
    stopped: string[];
    failures: CtrlinkRelayFailure[];
    events: Array<{
        type: CtrlinkRelayIfaceEventType;
        iface: CtrlinkRelayIface;
    }>;
}> {
    const cfg = config();
    const ifaces = netIfaces.list();
    const eligible = new Set(eligibleInterfaces(ifaces, cfg));
    const started: string[] = [];
    const stopped: string[] = [];
    const failuresOut: CtrlinkRelayFailure[] = [];
    const events: Array<{
        type: CtrlinkRelayIfaceEventType;
        iface: CtrlinkRelayIface;
    }> = [];
    /** Relays started by THIS pass — rolled back if a later one fails (spec §10.3). */
    const startedThisPass: string[] = [];

    // Interfaces no longer offered. (protocol.md §1: removals never reindex
    // the other ports.)
    //
    // A configured-in uplink whose netdev is still present is merely
    // flapping — a cellular link mid-CGNAT transition keeps its netdev but
    // briefly has no IPv4, and `network.interfaces` (which lists only
    // addressful interfaces) hides it. Keep its mapping and report
    // `interface_down`, so it returns on the SAME port instead of the churn
    // every wwan0 address change used to cause. A netdev that is gone, or an
    // interface no longer configured-in, is a real removal: free the mapping
    // and report `interface_removed`.
    const allow = cfg.interfaceAllow.map((r) => new RegExp(r, "i"));
    const ignore = cfg.interfaceIgnore.map((r) => new RegExp(r, "i"));
    // The persisted `portMap` is the source of truth for "ever offered", not the
    // runtime `relays`/`downIfaces` maps. A mapping can survive a process
    // restart with no live relay — e.g. an interface that was removed or
    // renamed since it was last offered. Such a key would otherwise never be
    // visited here, so `freePort` never runs and it stays in the state file
    // forever, inflating `allocatePort`'s high-water mark. Fold the persisted
    // keys in so stale ones are pruned on the next sync.
    for (const name of new Set([
        ...relays.keys(),
        ...downIfaces.keys(),
        ...Object.keys(cfg.portMap),
    ])) {
        if (eligible.has(name)) continue;
        await stopRelay(name);
        stopped.push(name);
        if (nameEligible(name, allow, ignore) && ifaceNetdevExists(name)) {
            // Flap: present netdev, still configured-in, just no IPv4 right
            // now. Keep the mapping, mark down, no `interface_removed`.
            failures.set(name, "no IPv4 address");
            downIfaces.set(name, {});
            if (seenIfaces.has(name))
                events.push({
                    type: "interface_down",
                    iface: {
                        iface_name: name,
                        ip: "",
                        udp_port: config().portMap[name] ?? 0,
                        state: "down",
                        uplink: true,
                    },
                });
            core.logEvent("warn", "Relay", `${name} lost its IPv4 — port kept`);
            continue;
        }
        if (seenIfaces.has(name)) {
            const { addr, port } = ifaceInfo(name, ifaces);
            events.push({
                type: "interface_removed",
                iface: {
                    iface_name: name,
                    ip: addr,
                    udp_port: port,
                    state: "down",
                    uplink: true,
                },
            });
        }
        freePort(name);
        failures.delete(name);
        seenIfaces.delete(name);
    }

    // Start / update relays for eligible interfaces.
    for (const name of [...eligible]) {
        const addr = ifaceAddress(name, ifaces, cfg);
        const port = allocatePort(name);
        const existed = seenIfaces.has(name);
        markSeen(name);
        if (!addr) {
            // No IPv4: mark down (mapping kept), report the transition.
            failures.set(name, "no IPv4 address");
            failuresOut.push({
                interfaceName: name,
                reason: "no IPv4 address",
            });
            if (existed) {
                await stopRelay(name);
                downIfaces.set(name, {});
                events.push({
                    type: "interface_down",
                    iface: {
                        iface_name: name,
                        ip: "",
                        udp_port: port,
                        state: "down",
                        uplink: true,
                    },
                });
            }
            core.logEvent("warn", "Relay", `no IPv4 on ${name}`);
            continue;
        }
        // Carrier down: mark down (mapping kept), report the transition.
        if (!carrierUp(name)) {
            failures.set(name, "interface is down");
            failuresOut.push({
                interfaceName: name,
                reason: "interface is down",
            });
            if (existed) {
                await stopRelay(name);
                downIfaces.set(name, {});
                events.push({
                    type: "interface_down",
                    iface: {
                        iface_name: name,
                        ip: addr,
                        udp_port: port,
                        state: "down",
                        uplink: true,
                    },
                });
            }
            core.logEvent(
                "warn",
                "Relay",
                `${name} is down — port ${port} kept`,
            );
            continue;
        }
        const existing = relays.get(name);
        const existingAddr = lastIfaceAddr.get(name);
        if (existing && existingAddr === addr) continue; // already correct
        const wasDown = !existing && (existed || downIfaces.has(name));
        if (existing) {
            // Interface address changed: restart on the SAME (kept) port. The
            // old external CGNAT translation is dead the moment the address
            // moved — drop it so the restart retranslates under the new one.
            await stopRelay(name);
            await flushLegConntrack(name);
        }
        try {
            await startRelay(name, addr, port);
            started.push(name);
            startedThisPass.push(name);
            if (wasDown)
                events.push({
                    type: "interface_up",
                    // Carries the `tunnel` offer so the encoder rebuilds the
                    // vif from this event alone (no `hello` resnapshot needed).
                    iface: liveIfaceEventIface(name, addr, port, "up"),
                });
            else if (existed || runtimeSync)
                // `runtimeSync`: an interface first seen while the relay is
                // already running (hotplug / new segment) must not wait for
                // the next `hello` — connected encoders get it now, WITH the
                // tunnel offer, so the vif appears immediately.
                events.push({
                    type: "interface_added",
                    iface: liveIfaceEventIface(name, addr, port, "up"),
                });
        } catch (e) {
            const reason = errorMessage(e);
            failures.set(name, reason);
            failuresOut.push({ interfaceName: name, reason });
            if (existed) {
                downIfaces.set(name, { reason });
                events.push({
                    type: "interface_down",
                    iface: {
                        iface_name: name,
                        ip: addr,
                        udp_port: port,
                        state: "down",
                        uplink: true,
                    },
                });
            }
            if (rollbackOnFailure) {
                // A start is atomic: a failure stops the relays this pass brought up.
                for (const s of startedThisPass) await stopRelay(s);
                startedThisPass.length = 0;
                started.length = 0;
                // stopRelay() clears the rolled-back entries; re-record this one.
                failures.set(name, reason);
                core.logEvent(
                    "error",
                    "Relay",
                    `start ${name} failed — rolled back: ${reason}`,
                );
                core.notifyStateChange();
                await writeStatusFile();
                throw new ApiError(
                    `cannot start relay on ${name}: ${reason}`,
                    409,
                );
            }
            core.logEvent("error", "Relay", `start ${name}: ${reason}`);
        }
    }

    core.notifyStateChange();
    await writeStatusFile();
    return { started, stopped, failures: failuresOut, events };
}

async function stopAll(): Promise<void> {
    for (const name of [...relays.keys()]) await stopRelay(name);
    downIfaces.clear();
    failures.clear();
    core.notifyStateChange();
    await writeStatusFile();
}

/** A network interface set changed: resync + forward the interface events.
 * Runs even when no relay is up: that is exactly the moment a recovered or
 * hot-plugged interface must be announced (`interface_up` /
 * `interface_added`) — skipping the sync there is what left the encoders on
 * a dead path until the next reconnect. `enabled` (not relay count) gates it:
 * a disabled module never starts relays from a network event. */
async function runNetworkChange(): Promise<void> {
    if (!config().enabled) return;
    // A segment change can move an encoder on- or off-link from one of our
    // interfaces — reclassify before the events below are fanned out.
    await refreshDirectIfaces();
    const { events } = await syncRelays();
    pushIfaceEvents(events);
    // The uplink set / addresses may have moved — reconcile the tunnel netdev set.
    reconcileTunnelsNow();
    // A channel that opened before this change carried a stale snapshot —
    // re-send the full `hello` (the only message carrying tunnel offers).
    resnapshotStaleChannels();
}

/** Serialize network-change passes. A real unplug → replug fires the network
 * watcher back-to-back; without serialization the two passes interleave their
 * `syncRelays` / `pushIfaceEvents` / `resnapshotStaleChannels`, so a stale
 * `hello` (captured while the leg was down — no tunnel offer) can reach the
 * encoder AFTER the fresh spec-carrying `interface_added`, and the encoder's
 * whole-set `setTunnelOffers` replace clobbers the rebuilt vif. Chaining each
 * pass onto a tail promise (like `reconcileTunnelsNow`) guarantees the last
 * pass — the one reflecting the leg back up — is what the encoder ends on. */
let networkChangeTail: Promise<void> = Promise.resolve();
function onNetworkChange(): void {
    networkChangeTail = networkChangeTail.then(async () => {
        try {
            await runNetworkChange();
        } catch {
            // Never break the chain — a later event must still converge state.
        }
    });
}

// ----------------------------------------------------------------------
// Encoder discovery + relay → encoder WebSocket channels (protocol.md §2–§5)
// ----------------------------------------------------------------------
/** The relay identity sent in the WS hello (hostnames change when the
 * box is renamed; that is acceptable — encoders track the session, not us). */
const RELAY_ID = hostname() || "ctrlirl-relay";

/** Reconnect backoff for a dropped relay → encoder WebSocket. */
const ENCODER_WS_RECONNECT_MS = 5_000;

interface EncoderChannel {
    ws: WebSocket;
    gen: number;
    timer?: ReturnType<typeof setTimeout>;
    /** Keepalive ping timer (cleared when the channel closes). */
    hbeat?: ReturnType<typeof setInterval>;
    /** Signature of the last `hello`'s interface set (names + IPs + whether
     * each carries a tunnel offer). Compared against the live set to re-send
     * a full `hello` when it changes — the per-interface events do NOT carry
     * the tunnel offers, and the tunnel netdevs (and thus the specs) are
     * built asynchronously AFTER the first snapshot, so an encoder that got
     * a bare / pre-tunnel snapshot would otherwise have no tunnel. */
    announcedSig?: string;
}
/** The live relay → encoder channels, keyed by `encoder_id` (announces are
 * re-sent periodically, so the key is stable). */
const encoderChannels = new Map<string, EncoderChannel>();
/** A pending connect (so overlapping reconciles never open two sockets). */
const pendingConnects = new Set<string>();

/** A stable signature of the current advertise set: each interface's name,
 * IP, and whether it carries a tunnel offer. Two snapshots with the same
 * signature are equivalent as far as the encoder's vif reconcile is
 * concerned. */
function announcedSig(ifaces: CtrlinkRelayIface[]): string {
    return ifaces
        .map((i) => `${i.iface_name}:${i.ip}:tunnel=${i.tunnel ? 1 : 0}`)
        .sort()
        .join("|");
}

/**
 * Re-send the FULL `hello` snapshot to any live encoder channel whose last
 * snapshot no longer matches the live set. Closes two races where the
 * per-interface events are insufficient (they never carry the tunnel offers):
 * (1) the WS channel opens before the network list is populated (0 ifaces),
 * and (2) the tunnel netdevs — and thus the tunnel specs — are built
 * asynchronously AFTER the first snapshot. A stale / pre-tunnel snapshot
 * would leave the encoder with no tunnel. Idempotent + cheap: a full resend
 * only when the signature moved.
 */
function resnapshotStaleChannels(force = false): void {
    if (encoderChannels.size === 0) return;
    const ifaces = relayIfaceList();
    const liveSig = announcedSig(ifaces);
    let frame: string | undefined;
    for (const [encoderId, st] of encoderChannels) {
        if (st.ws.readyState !== WebSocket.OPEN) continue;
        if (!force && st.announcedSig === liveSig) continue;
        frame ??= helloFrame(ifaces);
        st.announcedSig = liveSig;
        try {
            st.ws.send(frame);
            log.info(
                `ctrlink_relayre-sent full snapshot to encoder ${encoderId} (${ifaces.length} iface(s)) — ${
                    force ? "periodic refresh" : "startup snapshot was stale"
                }`,
            );
        } catch (e) {
            log.warn(
                `ctrlink_relaysnapshot re-send to ${encoderId} failed: ${errorMessage(e)}`,
            );
        }
    }
}

/** The full snapshot message (protocol.md §3/§4: sent on every (re)connect). */
function helloFrame(ifaces: CtrlinkRelayIface[]): string {
    return JSON.stringify({
        type: "hello",
        relay_id: RELAY_ID,
        proto: CTRLINK_RELAY_WS_PROTOCOL,
        interfaces: ifaces,
    } satisfies CtrlinkRelayWsMessage);
}

function closeEncoderChannel(key: string, gen: number): void {
    const st = encoderChannels.get(key);
    if (!st || st.gen !== gen) return; // already replaced / stopped
    if (st.timer) clearTimeout(st.timer);
    if (st.hbeat) clearInterval(st.hbeat);
    encoderChannels.delete(key);
    try {
        st.ws.close();
    } catch {
        /* already closed */
    }
}

function stopEncoderChannel(key: string): void {
    const st = encoderChannels.get(key);
    if (st) closeEncoderChannel(key, st.gen);
    pendingConnects.delete(key);
}

/**
 * Dial the encoder's WebSocket server (protocol.md §3: the encoder is the
 * server, the relay the client) and send the full snapshot. Failed connects
 * retry with a backoff while the encoder is still known.
 */
function startEncoderChannel(e: CtrlinkDiscoveredEncoder): void {
    if (pendingConnects.has(e.encoderId)) return;
    // An open (or connecting) channel already exists: do NOT dial again. The
    // reconcile runs every announce tick, and a re-dial leaks the previous
    // socket (the relay never closes it), so the encoder sees a fresh
    // "relay WS connected" every 5 s — the flapping pattern. A failed connect
    // removes the entry via `fail()`, which owns the re-dial.
    const existing = encoderChannels.get(e.encoderId);
    if (
        existing &&
        (existing.ws.readyState === WebSocket.OPEN ||
            existing.ws.readyState === WebSocket.CONNECTING)
    )
        return;
    pendingConnects.add(e.encoderId);
    const gen = (existing?.gen ?? 0) + 1;
    const url = `ws://${e.ip}:${e.wsPort}/ctrlink${
        e.token ? `?token=${encodeURIComponent(e.token)}` : ""
    }`;
    let ws: WebSocket;
    try {
        ws = new WebSocket(url);
    } catch {
        pendingConnects.delete(e.encoderId);
        return;
    }
    const st: EncoderChannel = { ws, gen };
    encoderChannels.set(e.encoderId, st);
    ws.onopen = (): void => {
        pendingConnects.delete(e.encoderId);
        // The channel is live: keep the encoder's TTL fresh (a live channel
        // is self-sustaining; discovery only matters for the dial). Stamp
        // NOW — `e` is a snapshot from channel start and goes stale.
        noteEncoder({ ...e, lastSeen: Date.now() });
        // Full snapshot on (re)connect — the encoder has a consistent view.
        const ifaces = relayIfaceList();
        st.ws.send(helloFrame(ifaces));
        st.announcedSig = announcedSig(ifaces);
        lastWsAdvertiseAt = Date.now();
        // Keepalive: the encoder replies `pong`; every frame in both
        // directions refreshes the registry TTL (protocol.md §3).
        st.hbeat = setInterval(() => {
            if (st.ws.readyState !== WebSocket.OPEN) return;
            try {
                st.ws.send(JSON.stringify({ type: "ping" }));
            } catch {
                /* close handler owns the re-dial */
            }
        }, CTRLINK_ANNOUNCE_INTERVAL_MS);
        // No `unref`: Bun's `Timeout.unref()` clears the timer, which would
        // silently stop the WS keepalive pings.
        log.info(
            `ctrlink_relayWS connected to encoder ${e.encoderId} — snapshot sent (${ifaces.length} iface(s))`,
        );
        // The link state surfaced on the card changed — refresh it now
        // (don't wait for the next announce tick).
        core.notifyStateChange();
        void writeStatusFile();
    };
    ws.onmessage = (ev: MessageEvent): void => {
        // Any frame from the encoder (pong / events) proves the channel is
        // alive → refresh the registry TTL so the sweep never reaps a live
        // channel. `e` is a channel-start snapshot — stamp NOW.
        noteEncoder({ ...e, lastSeen: Date.now() });
        // No tunnel key exchange: the relay pins this encoder as a single
        // peer (first datagram source wins) on each `rtltun-<if>` pump.
        void ev;
    };
    const fail = (why: string): void => {
        if (encoderChannels.get(e.encoderId) !== st) return; // replaced
        closeEncoderChannel(e.encoderId, st.gen);
        // Release the "dial in progress" flag. Without this a close after the
        // first successful open leaves the id in `pendingConnects` forever:
        // the re-dial (`startEncoderChannel`) and the re-announce path
        // (`onEncoderAnnounced` `isNew`) are both gated on it, so the relay
        // permanently stops re-dialing after any encoder restart — no `hello`,
        // no tunnel offers.
        pendingConnects.delete(e.encoderId);
        // The link state surfaced on the card changed — refresh it now.
        core.notifyStateChange();
        void writeStatusFile();
        if (knownEncoders().some((x) => x.encoderId === e.encoderId)) {
            log.warn(
                `ctrlink_relayWS to encoder ${e.encoderId} lost (${why}) — retrying in ${ENCODER_WS_RECONNECT_MS / 1000}s`,
            );
            st.timer = setTimeout(() => {
                // Dial the freshest registry entry (its ip/port/token can
                // have moved since this channel started) rather than the
                // channel-start snapshot.
                const fresh = knownEncoders().find(
                    (x) => x.encoderId === e.encoderId,
                );
                if (fresh) startEncoderChannel(fresh);
            }, ENCODER_WS_RECONNECT_MS);
            // No `unref`: Bun's `Timeout.unref()` clears the timer, which would
            // silently drop the reconnect attempt.
        }
    };
    ws.onerror = (): void => {}; // the close handler carries the reason
    ws.onclose = (ev): void => fail(ev.reason || "closed");
}

/**
 * Reconcile the channel set to the known encoders: start missing, stop the
 * ones we stopped hearing (or that left the registry). An OPEN/CONNECTING
 * channel is never stopped here: it refreshes its own TTL (keepalive), so an
 * "unknown" encoder behind a live socket is a registry artifact, and a truly
 * dead peer closes itself (the `fail` handler then owns the cleanup).
 */
function reconcileEncoderChannels(): void {
    const knownIds = new Set<string>();
    for (const enc of knownEncoders()) {
        knownIds.add(enc.encoderId);
        startEncoderChannel(enc);
    }
    for (const [key, st] of [...encoderChannels]) {
        if (
            !knownIds.has(key) &&
            st.ws.readyState !== WebSocket.OPEN &&
            st.ws.readyState !== WebSocket.CONNECTING
        )
            stopEncoderChannel(key);
    }
    // A new encoder may have appeared → reconcile the tunnel netdev set.
    reconcileTunnelsNow();
}

/**
 * Control-server path (protocol.md §2.2): ask the control server for
 * registered encoders and hand them to the encoder registry. Best-effort —
 * a down / unreachable control server must never block UDP discovery.
 * Throttled to one poll per 30 s.
 */
/**
 * MUST stay well under the encoder registry TTL (15 s) — a control-server-
 * only link (both boxes reachable, no LAN discovery) must be able to keep
 * the entry fresh on its own.
 */
const CONTROL_SERVER_INTERVAL_MS = 10_000;
/** Reset the control-server poll throttle (tests — the timestamp persists across cases). */
export function resetControlServerCheck(): void {
    lastControlServerCheck = 0;
}
async function ensureControlServerEncoders(): Promise<void> {
    if (Date.now() - lastControlServerCheck < CONTROL_SERVER_INTERVAL_MS)
        return;
    lastControlServerCheck = Date.now();
    if (core.config.DRY_RUN) return;
    try {
        const devs = await core.listDevices();
        // The bridge target runs the ctrlink_streamer module; the roles that
        // run it come from the roles' own module lists (the module never names
        // a role).
        const streamerRoles = new Set(core.roleRuns("ctrlink_streamer"));
        for (const d of devs) {
            if (d.role === undefined || !streamerRoles.has(d.role) || !d.online)
                continue;
            const info = (await core.requestDevice(
                d.id,
                "ctrlink_streamer.encoderInfo",
            )) as {
                encoderId?: string;
                ip?: string;
                wsPort?: number;
                token?: string;
            } | null;
            if (!info?.ip || !info.wsPort) continue;
            // Canonical identity: the encoder's OWN `encoder_id` (what its
            // UDP / mDNS announces carry), NOT the control server's device
            // name — a renamed device (the server entry saying
            // "moblin-encoder" while the box announces "rpi4") would
            // otherwise register under two ids and show twice.
            const id = info.encoderId ?? d.hostname ?? d.id;
            if (knownEncoders().some((x) => x.encoderId === id)) continue;
            noteEncoder({
                encoderId: id,
                ip: info.ip,
                wsPort: info.wsPort,
                proto: CTRLINK_RELAY_WS_PROTOCOL,
                token: info.token,
                discoveredAt: { "control-server": Date.now() },
                lastSeen: Date.now(),
            });
            void refreshDirectIfaces();
            const enc = knownEncoders().find((x) => x.encoderId === id);
            if (enc) {
                startEncoderChannel(enc);
                reconcileTunnelsNow();
            }
        }
    } catch {
        /* control server down or link closed — UDP discovery keeps working */
    }
}

/** The events the last `pushIfaceEvents` call handed to the encoder WS
 * channels (test seam). */
let lastPushEvents: Array<{
    type: CtrlinkRelayIfaceEventType;
    iface: CtrlinkRelayIface;
}> = [];

/** Test seam: the events the last `pushIfaceEvents` forwarded to the
 * connected encoders (empty after a push with no changes). */
export function lastWsPushEvents(): Array<{
    type: CtrlinkRelayIfaceEventType;
    iface: CtrlinkRelayIface;
}> {
    return lastPushEvents;
}

/** Forward interface change events to every connected encoder (§4).
 * Directly-connected interfaces are dropped: advertising them (e.g. an
 * `interface_added` for hot-plugged media) would make the encoder tunnel a
 * segment it already owns — it must stay a plain direct uplink. */
export function pushIfaceEvents(
    events: Array<{
        type: CtrlinkRelayIfaceEventType;
        iface: CtrlinkRelayIface;
    }>,
): void {
    const visible = events.filter(
        (ev) => !directIfaces.has(ev.iface.iface_name),
    );
    lastPushEvents = visible;
    for (const ev of visible) {
        for (const [key, st] of encoderChannels) {
            const msg = JSON.stringify({ type: ev.type, iface: ev.iface });
            try {
                if (st.ws.readyState === WebSocket.OPEN) st.ws.send(msg);
            } catch (e) {
                log.warn(
                    `ctrlink_relayWS send to ${key} failed: ${errorMessage(e)}`,
                );
            }
        }
    }
}

/**
 * An encoder (re-)announced itself (UDP discovery) — dial it if new.
 * Exposed for tests.
 */
export function onEncoderAnnounced(e: CtrlinkDiscoveredEncoder): void {
    const isNew =
        !encoderChannels.has(e.encoderId) && !pendingConnects.has(e.encoderId);
    void (async () => {
        // A (new) encoder may sit on one of our segments — reclassify the
        // direct set before the snapshot/events go out to it.
        await refreshDirectIfaces();
        // The encoder is now known → the transport link is classified.
        // Recompute the tunnel uplink set NOW (excluding the transport link)
        // so we never build a `rtltun-<dedlink>` tunnel-over-the-tunnel; this
        // also refreshes `lastUplinks` for the next reconcile.
        reconcileTunnelsNow();
        if (!isNew) return;
        startEncoderChannel(e);
    })();
}

/** Stop all relay → encoder channels (module stop). */
function stopEncoderChannels(): void {
    for (const key of [...encoderChannels.keys()]) stopEncoderChannel(key);
    lastWsAdvertiseAt = undefined;
    pendingConnects.clear();
}

/** mDNS browse callback (protocol.md §2/§3): encoder TXT is flat
 * (id/ip/port/proto/tok). */
function onMdnsEncoder(f: MdnsFound): void {
    const encoderId = f.fields.get("id");
    const ip = f.fields.get("ip");
    const wsPort = Number(f.fields.get("port") ?? "");
    if (!encoderId || !ip || !Number.isInteger(wsPort) || wsPort <= 0) return;
    const enc: CtrlinkDiscoveredEncoder = {
        encoderId,
        ip,
        wsPort,
        proto: Number(f.fields.get("proto") ?? "1") || 1,
        token: f.fields.get("tok") ?? undefined,
        discoveredAt: { mdns: Date.now() },
        lastSeen: Date.now(),
    };
    noteEncoder(enc);
    onEncoderAnnounced(enc);
}

/** Periodic forced `hello` refresh cadence: re-send the full snapshot to
 * every live channel regardless of the signature, so an encoder whose state
 * diverged from ours for ANY reason (a hello missed mid-transition, an
 * encoder-side module restart with no reconnect yet) converges within one
 * interval — the encoder's `setTunnelOffers` is idempotent for an unchanged
 * set, so a repeated identical hello causes zero churn. */
const HELLO_FORCE_RESYNC_MS = 60_000;
let lastForcedHelloAt = 0;

/** Exported for tests (drives a sweep pass on demand, like the 5s timer). */
export async function runEncoderSweep(): Promise<void> {
    if (encoderSweepBusy) return;
    encoderSweepBusy = true;
    try {
        sweepEncoders();
        // Self-heal the direct set: a sweep may have dropped encoders,
        // releasing interfaces that were filtered out for them. Await it so
        // the tunnel reconcile below sees a fresh transport-link exclusion.
        await refreshDirectIfaces();
        reconcileEncoderChannels();
        reconcileTunnelsNow();
        // A channel opened before the network list was populated can have a
        // bare hello. Resend once the uplink set is known — and every
        // `HELLO_FORCE_RESYNC_MS` unconditionally, as the divergence backstop.
        const now = Date.now();
        if (now - lastForcedHelloAt >= HELLO_FORCE_RESYNC_MS) {
            lastForcedHelloAt = now;
            resnapshotStaleChannels(true);
        } else {
            resnapshotStaleChannels();
        }
        void ensureControlServerEncoders();
    } finally {
        encoderSweepBusy = false;
    }
}

/**
 * Start encoder discovery (protocol.md §2/§3): the UDP-announce listener on
 * the well-known port, the mDNS encoder-service browser, and the TTL sweep /
 * control-server reconciler. Idempotent.
 */
function startDiscovery(): void {
    startListeningForEncoders(onEncoderAnnounced, {
        dryRun: core.config.DRY_RUN,
    });
    // mDNS path: encoders advertise `_ctrlirl-encoder._udp.local`.
    mdnsBrowseStop?.();
    mdnsBrowseStop = startMdnsBrowser({
        service: MDNS_ENCODER_SERVICE,
        dryRun: core.config.DRY_RUN,
        onFound: onMdnsEncoder,
    });
    if (!encoderSweep) {
        encoderSweep = setInterval(() => {
            void runEncoderSweep().catch((err: unknown) =>
                log.warn(
                    `encoder discovery sweep failed: ${errorMessage(err)}`,
                ),
            );
        }, CTRLINK_ANNOUNCE_INTERVAL_MS);
        // No `unref`: Bun's `Timeout.unref()` clears the timer, which would
        // silently stop the encoder sweep (expired encoders never reaped).
    }
}

/** Stop encoder discovery and tear down every relay → encoder channel. */
function stopDiscovery(): void {
    stopListeningForEncoders();
    mdnsBrowseStop?.();
    mdnsBrowseStop = undefined;
    if (encoderSweep) {
        clearInterval(encoderSweep);
        encoderSweep = undefined;
    }
    stopEncoderChannels();
}

/**
 * Advertise this relay to encoders via BOTH paths (protocol.md §3): UDP
 * broadcasts on 10333 AND the mDNS `_ctrlirl-relay._udp.local` service. mDNS
 * TXT is compact (`h`; `ip`; `i=name=addr:port;...`), so the endpoint list is
 * truncated at 255 B — the encoder keeps the longer set across sources (the
 * full list comes back with the next WS hello).
 */
function startAdvertiseAll(): void {
    // Per-segment announce sockets: bind addresses are the REAL interface
    // addresses, not the announce payload's (a manual `announceHost`
    // override collapses the payload to one IP — see `startAnnouncing`).
    const segs = buildStatus()
        .availableInterfaces.map((i) => i.address)
        .filter((a): a is string => typeof a === "string" && a.length > 0);
    startAnnouncing(announcePayload, {
        dryRun: core.config.DRY_RUN,
        binds: segs,
    });
    mdnsAdvertiseStop?.();
    mdnsAdvertiseStop = startMdnsAdvertiser({
        instance: hostname() || "ctrlirl-relay",
        service: MDNS_RELAY_SERVICE,
        servicePort: CTRLINK_DISCOVERY_PORT,
        dryRun: core.config.DRY_RUN,
        onAdvertise: (ts) => {
            lastMdnsAnnounceAt = ts;
        },
        buildTxt: (): string[] | null => {
            const p = announcePayload();
            if (!p) return null;
            const fields = [`h=${p.hostname ?? p.host}`, `ip=${p.host}`];
            const i = p.interfaces
                .map((e) => `${e.name}=${e.address}:${e.listenPort}`)
                .join(";");
            if (i) fields.push(`i=${i}`);
            return fields;
        },
    });
}

/** Stop both relay-advertise paths (UDP + mDNS). */
function stopAdvertiseAll(): void {
    stopAnnouncing();
    mdnsAdvertiseStop?.();
    mdnsAdvertiseStop = undefined;
    lastMdnsAnnounceAt = undefined;
}

// ----------------------------------------------------------------------
// Registration
// ----------------------------------------------------------------------
const registration: BackendModule<ModuleCore> = {
    kind: "device",
    id: "ctrlink_relay",
    title: "Ctrlink Relay",
    /** Depends on the network module for the interface list + monitor. */
    dependencies: ["network"],
    methods: [
        "ctrlink_relay.start",
        "ctrlink_relay.stop",
        "ctrlink_relay.status",
        "ctrlink_relay.getConfig",
        "ctrlink_relay.setConfig",
    ],
    events: ["ctrlink_relay.stats"],
    configDefaults: {
        enabled: false,
        nat: true,
        // The UDP IP tunnel is the default (and only) transport.
        tunnel: true,
        listenPortBase: 4000,
        interfaceAllow: [],
        interfaceIgnore: ["docker.*", "veth.*"],
        interfaceNameOverrides: {},
        logLevel: "info",
    },
    log: logWording,
    bind(c) {
        core = c;
        netIfaces = requireCapability<NetworkInterfaces>("network.interfaces");
    },
    /**
     * `modules.configure`: persist the settings-page fields to the module slice.
     * Without this hook the settings page would only save `enabled`. The core
     * restarts the module afterwards, so a port-base change
     * re-syncs the relays (spec §5.4).
     */
    configure(patch, s) {
        const next: Partial<CtrlinkRelayConfig> = {};
        if (typeof patch.enabled === "boolean") {
            next.enabled = patch.enabled;
            s.enabled = patch.enabled;
        }
        if (typeof patch.nat === "boolean") next.nat = patch.nat;
        // `tunnel` replaces `wireGuard`; accept both (the alias is read back
        // as `tunnel ?? wireGuard`).
        if (typeof patch.tunnel === "boolean") {
            next.tunnel = patch.tunnel;
            s.tunnel = patch.tunnel;
        }
        if (typeof patch.wireGuard === "boolean") {
            next.wireGuard = patch.wireGuard;
            s.wireGuard = patch.wireGuard;
        }
        if (typeof patch.announceHost === "string")
            next.announceHost = patch.announceHost.trim();
        if (typeof patch.listenPortBase === "number")
            next.listenPortBase = patch.listenPortBase;
        if (Array.isArray(patch.interfaceAllow))
            next.interfaceAllow = (patch.interfaceAllow as string[]).filter(
                (v) => typeof v === "string",
            );
        if (Array.isArray(patch.interfaceIgnore))
            next.interfaceIgnore = (patch.interfaceIgnore as string[]).filter(
                (v) => typeof v === "string",
            );
        if (typeof patch.logLevel === "string")
            next.logLevel = patch.logLevel as CtrlinkRelayConfig["logLevel"];
        if (Object.keys(next).length > 0) saveConfig(next);
    },
    async start(ctx) {
        core = ctx.core;
        // Make sure the interface monitor is running (it may not be if the
        // network module's slice is disabled on this role).
        await netIfaces.ensureMonitoring();
        netUnsub = netIfaces.onChanged(() => onNetworkChange());
        // Plain-UDP↔TUN multi-uplink transport: one `rtltun-<if>` netdev +
        // `udpip` server pump per advertised uplink + per-uplink egress policy
        // route / NAT. First pass is empty (no encoders yet) and grows as they
        // announce.
        configureRelayTunnelsNow();
        reconcileTunnelsNow();
        // Sample each relay's live forwarded throughput (bytes/sec) for the
        // card's "real speed" — the negotiated link speed is not what matters.
        rateSampler.start();
        // Interface history: an interface that got a port mapping before this
        // process started must not be re-announced as `interface_added` — it
        // goes out in the WS snapshot (protocol.md §4).
        reseedSeen();
        runtimeSync = false; // the snapshot sync below is silent for first-seen ifaces
        lastForcedHelloAt = 0; // first forced refresh HELLO_FORCE_RESYNC_MS after start
        // Learn encoders (protocol.md §2): UDP announces on the discovery
        // port + a throttled control-server lookup. The listener callback
        // dials each new encoder's WebSocket; the sweep drops encoders that
        // stop announcing and reconciles the channel set.
        if (config().enabled) startDiscovery();
        // Autostart if the slice is enabled. Best-effort: a single interface's
        // bind conflict must not crash the client on boot — the failed interface
        // is recorded in status (`failures`) and the others keep running.
        if (config().enabled) {
            const res = await syncRelays(false);
            pushIfaceEvents(res.events);
            if (res.started.length > 0) startAdvertiseAll();
            void ensureControlServerEncoders();
            // A WS channel that opened before the network list was populated
            // got a `hello` with few/no `wg` offers (the startup race) —
            // re-send the full snapshot now that the set is known.
            resnapshotStaleChannels();
        }
        // From here on, interface changes are runtime events: first-seen
        // interfaces are announced `interface_added` to the connected
        // encoders instead of waiting for the next `hello`.
        runtimeSync = true;
        ledState("relayRunning");
    },
    async stop() {
        netUnsub?.();
        netUnsub = undefined;
        runtimeSync = false;
        rateSampler.stop();
        stopAdvertiseAll();
        stopDiscovery();
        void stopRelayTunnels();
        await stopAll();
        ledState("idle");
    },
    /** Per-relay throughput (from the rate sampler) + uplink state. */
    registerMetrics(registry) {
        const bytesPerSec = registry.register({
            name: "ctrlirl_ctrlink_relay_relay_bytes_per_second",
            help: "Relay bytes per second, by direction and interface.",
            type: "gauge",
            labelNames: ["iface", "direction"],
        }) as GaugeHandle;
        const up = registry.register({
            name: "ctrlirl_ctrlink_relay_relay_up",
            help: "1 while the per-interface relay is running.",
            type: "gauge",
            labelNames: ["iface"],
        }) as GaugeHandle;
        const update = (): void => {
            for (const [name, relay] of relays) {
                const rate = rateSampler.get(name);
                bytesPerSec.set(rate?.rxBytesPerSec ?? 0, {
                    iface: name,
                    direction: "rx",
                });
                bytesPerSec.set(rate?.txBytesPerSec ?? 0, {
                    iface: name,
                    direction: "tx",
                });
                up.set(relay.isRunning() ? 1 : 0, { iface: name });
            }
        };
        update();
        // No `unref`: Bun's `Timeout.unref()` clears the timer, which would
        // silently freeze these gauges.
        setInterval(update, 10_000);
    },
    async status() {
        return {
            state: {
                ctrlink: buildStatus() as unknown as CtrlinkRelayState,
            },
        };
    },
    async dispatch(method: string, p: Params) {
        switch (method) {
            case "ctrlink_relay.status":
                return { ctrlink: buildStatus() };
            case "ctrlink_relay.getConfig":
                return { config: config() };
            case "ctrlink_relay.start": {
                core.cancelAutostart();
                const patch: Partial<CtrlinkRelayConfig> = {};
                if (p.announceHost !== undefined && p.announceHost !== "") {
                    patch.announceHost = requireHost(p, "announceHost");
                }
                if (Object.keys(patch).length > 0) saveConfig(patch);
                saveConfig({ enabled: true });
                startDiscovery();
                void ensureControlServerEncoders();
                // Best-effort: never throw on a per-interface bind conflict — the
                // failed interface is surfaced in `ctrlink.failures`, others run.
                const result = await syncRelays(false);
                pushIfaceEvents(result.events);
                // Both UDP + mDNS advertise paths (per-segment sockets), so a
                // UI start (e.g. after an announceHost change) is consistent
                // with the autostart path.
                if (result.started.length > 0) startAdvertiseAll();
                return { ctrlink: buildStatus(), ...result };
            }
            case "ctrlink_relay.stop":
                core.cancelAutostart();
                saveConfig({ enabled: false });
                stopAnnouncing();
                stopDiscovery();
                await stopAll();
                return { ctrlink: buildStatus() };
            case "ctrlink_relay.setConfig": {
                const patch: Partial<CtrlinkRelayConfig> = {};
                if (p.enabled !== undefined)
                    patch.enabled = requireBoolean(p, "enabled");
                if (p.nat !== undefined) patch.nat = requireBoolean(p, "nat");
                if (p.announceHost !== undefined) {
                    const ip = String(p.announceHost).trim();
                    patch.announceHost =
                        ip === "" ? "" : requireHost(p, "announceHost");
                }
                if (p.listenPortBase !== undefined) {
                    const base = Number(p.listenPortBase);
                    if (!Number.isInteger(base) || base < 1 || base > 65535)
                        throw new ApiError("listenPortBase out of range", 400);
                    patch.listenPortBase = base;
                }
                if (p.interfaceAllow !== undefined)
                    patch.interfaceAllow =
                        optionalStringList(p, "interfaceAllow") ?? [];
                if (p.interfaceIgnore !== undefined)
                    patch.interfaceIgnore =
                        optionalStringList(p, "interfaceIgnore") ?? [];
                if (p.interfaceNameOverrides !== undefined) {
                    const overrides = p.interfaceNameOverrides as Record<
                        string,
                        unknown
                    >;
                    if (typeof overrides !== "object" || overrides === null)
                        throw new ApiError(
                            "interfaceNameOverrides must be an object",
                            400,
                        );
                    patch.interfaceNameOverrides = Object.fromEntries(
                        Object.entries(overrides).map(([k, v]) => [
                            k,
                            String(v),
                        ]),
                    );
                }
                if (p.runtimeStatusFile !== undefined) {
                    const path = String(p.runtimeStatusFile);
                    if (!path.startsWith("/"))
                        throw new ApiError(
                            "runtimeStatusFile must be an absolute path",
                            400,
                        );
                    patch.runtimeStatusFile = path;
                }
                if (p.logLevel !== undefined) {
                    const level = String(p.logLevel);
                    if (
                        !["trace", "debug", "info", "warn", "error"].includes(
                            level,
                        )
                    )
                        throw new ApiError("invalid logLevel", 400);
                    patch.logLevel = level as CtrlinkRelayConfig["logLevel"];
                }
                saveConfig(patch);
                // Restart affected relays if the config that affects them changed
                // and forward the resulting interface events to the connected
                // encoders (a config change can add/drop interfaces — the
                // encoder must not wait for the next `hello` for that).
                if (
                    patch.listenPortBase !== undefined ||
                    patch.interfaceAllow !== undefined ||
                    patch.interfaceIgnore !== undefined ||
                    patch.interfaceNameOverrides !== undefined
                ) {
                    if (config().enabled) {
                        const res = await syncRelays();
                        pushIfaceEvents(res.events);
                        if (res.started.length > 0) startAdvertiseAll();
                    } else await stopAll();
                }
                // A tunnel/wireGuard (or enabled) toggle (re)loads the tunnel
                // transport: re-bind the enabled state + reconcile the netdev
                // set now. The bind is a pure rebind (idempotent), so an
                // `enabled: false` → `true` round-trip never leaves the
                // transport pinned to the old flag.
                if (
                    patch.tunnel !== undefined ||
                    patch.wireGuard !== undefined ||
                    patch.enabled !== undefined
                ) {
                    configureRelayTunnelsNow();
                    reconcileTunnelsNow();
                }
                return { config: config(), ctrlink: buildStatus() };
            }
            default:
                throw new ApiError(`unknown method ${method}`, 404);
        }
    },
    services: { consumes: ["network.interfaces"] },
};

export default registration;
