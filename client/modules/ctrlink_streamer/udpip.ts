/*
 * Encoder-side plain-UDP↔TUN multi-uplink vifs. For each relay-announced
 * uplink carrying a `tunnel` spec, the encoder builds ONE `rltun<R>_<if>` TUN
 * (`R` = the relay's stable 0-based index on this encoder, so two relays
 * exposing the same uplink name can't clash) backed by `createVirtualInterface`
 * (TUN + a UDP datagram socket that dials the relay and forwards IP packets),
 * plus per-vif policy routing so the vif egresses deterministically:
 *   - a source route (`from <localIp> lookup <t>` + `default dev <tun>`) via
 *     `applyVifSourceRoute`, and
 *   - an explicit transport-isolation route (`<endpoint>/32 dev <transportDev>
 *     table <t>`) so the OUTER tunnel UDP always leaves over the dedicated
 *     relay↔encoder link, never via the vif.
 *
 * On-link filter: an uplink whose name already exists as one of the encoder's
 * OWN interfaces is ignored — the encoder reaches that subnet directly and
 * doesn't tunnel it.
 *
 * No crypto, no key exchange — the relay pins this encoder as a single peer on
 * its side. Kernel `ip` work is a `CommandRunner` (tests inject a no-op); the
 * TUN/socket is a `vifFactory` seam (tests inject a mock).
 */
import { execFile } from "node:child_process";
import {
    applyVifSourceRoute,
    createVirtualInterface,
    removeVifSourceRoute,
    vifSourceTable,
} from "@ctrlirl/udp-relay";
import { routeSrc } from "@shared/ip_route";
import { sectionLogger } from "@shared/logger";

const log = sectionLogger("ctrlink_streamer");

import type {
    CommandRunner,
    VirtualInterface,
    VirtualInterfaceOptions,
} from "@ctrlirl/udp-relay";
import type { CtrlinkTunnelSpec } from "@shared/ctrlink_discovery";

export interface EncoderTunnelOffer {
    relayId: string;
    /** The relay's stable 0-based index on this encoder — names the vif
     * `rltun<index>_<if>` so two relays exposing the same uplink name can't clash. */
    relayIndex: number;
    spec: CtrlinkTunnelSpec;
}

interface EncoderVif {
    relayId: string;
    name: string;
    uplink: string;
    index: number;
    localIp: string;
    listenPort: number;
    table: number;
    /** The relay endpoint this vif dials (the transport-isolation target). */
    endpoint: string;
    /** The relay's per-uplink UDP port this vif dials (`spec.udpPort`). */
    port: number;
    vif: VirtualInterface;
}

/** The `rltun<relayIndex>_<uplink>` netdev name for one (relay, uplink) pair. */
export function encoderVifName(relayIndex: number, uplink: string): string {
    return `rltun${relayIndex}_${uplink}`;
}

const vifs = new Map<string, EncoderVif>();
let configured = false;
/** The encoder's iface that reaches the relay on the dedicated link (e.g.
 * `eth0`) — the destination of the transport-isolation route. */
let transportDev = "eth0";
let inFlight = false;
/** When the in-flight reconcile started — a reconcile that takes longer than
 * the window below is treated as stuck (a hung TUN / `ip` op) and the guard
 * is overridden, so a late flap recovery is never lost behind it forever. */
let inFlightSince = 0;
let RECONCILE_STUCK_MS = 30_000;
/** Test seam: shorten the stuck window so the guard-override is testable. */
export function setReconcileStuckMsForTest(ms: number): void {
    RECONCILE_STUCK_MS = ms;
}

/** The relay's per-uplink tunnel listen port (the vif's target display value;
 * the live socket binds an ephemeral port). Kept for continuity with the
 * `/30` slot addressing the relay uses. */
const TUNNEL_LISTEN_BASE = 51820;
/** The vif source-route table block per relay (10 tables each). `spec.uplinkIndex`
 * is the relay's slot — identical across relays exposing the same uplink — so
 * without a per-relay block two relays would install conflicting `default dev`
 * entries in the SAME table for one source IP. */
const VIF_TABLE_BLOCK = 10;
/** The per-relay source-route table ordinal (see `VIF_TABLE_BLOCK`). */
function encoderVifTableOrdinal(
    relayIndex: number,
    uplinkIndex: number,
): number {
    return relayIndex * VIF_TABLE_BLOCK + uplinkIndex;
}

/** Test seam: TUN/socket factory (default `createVirtualInterface`). */
let vifFactory: (opts: VirtualInterfaceOptions) => Promise<VirtualInterface> =
    createVirtualInterface;
/** Test seam: `ip`/`iptables` runner (default a real `execFile` adapter). */
let commandRunner: CommandRunner = defaultRunner;

/** Production `ip` runner: spawn via `execFile`, never throw (the lib checks
 * `exitCode`; a missing/failed binary just reports a non-zero code). */
function defaultRunner(
    cmd: string,
    ...args: string[]
): Promise<{ stdout: string; exitCode: number }> {
    return new Promise((resolve) => {
        execFile(cmd, args, { encoding: "utf8" }, (err, stdout, stderr) => {
            resolve({
                stdout: `${stdout ?? ""}${stderr ?? ""}`,
                exitCode: err
                    ? typeof err.code === "number"
                        ? err.code
                        : 1
                    : 0,
            });
        });
    });
}

export function setVifFactory(
    f: ((opts: VirtualInterfaceOptions) => Promise<VirtualInterface>) | null,
): void {
    vifFactory = f ?? createVirtualInterface;
}

export function setVifCommandRunner(r: CommandRunner | null): void {
    commandRunner = r ?? defaultRunner;
}

/** Arm the module (bind / start). Idempotent. */
export function configureEncoderTunnels(cfg: {
    enabled: boolean;
    transportDev?: string;
    /** The `ip`/`iptables` runner (defaults to a real `execFile` adapter). */
    commandRunner?: CommandRunner;
}): void {
    configured = cfg.enabled;
    if (cfg.transportDev) transportDev = cfg.transportDev;
    if (cfg.commandRunner) commandRunner = cfg.commandRunner;
}

/**
 * Reconcile the encoder's `rltun<R>_<if>` vifs toward the offered set.
 * `ownIfaces` is the encoder's own interface-name set (the on-link filter).
 */
export async function reconcileEncoderTunnels(
    offers: EncoderTunnelOffer[],
    ownIfaces: Set<string>,
): Promise<void> {
    if (!configured) {
        await teardownAll();
        return;
    }
    if (inFlight) {
        if (Date.now() - inFlightSince < RECONCILE_STUCK_MS) return;
        log.warn(
            `previous reconcile has been running for ${Math.round(
                (Date.now() - inFlightSince) / 1000,
            )}s — overriding the guard (a hung op must not block later offers)`,
        );
    }
    inFlight = true;
    inFlightSince = Date.now();
    try {
        // Desired: one offer per uplink, skipping any that collide with an
        // interface the encoder already owns (on-link filter). The uplink is
        // derived from the relay's `rtltun-<if>` spec name; the ENCODER's own
        // netdev is renamed `rltun<relayIndex>_<if>` (below) so two relays
        // that both expose `eth0` never produce a clashing name.
        const desired = new Map<
            string,
            {
                spec: CtrlinkTunnelSpec;
                relayId: string;
                relayIndex: number;
            }
        >();
        for (const { spec, relayId, relayIndex } of offers) {
            const uplink = spec.virtualInterface.replace(/^rtltun-/, "");
            if (ownIfaces.has(uplink)) continue; // on-link: don't tunnel it
            if (!desired.has(uplink))
                desired.set(uplink, { spec, relayId, relayIndex });
        }

        // Remove vifs no longer offered.
        for (const uplink of [...vifs.keys()])
            if (!desired.has(uplink)) await teardownVif(uplink);

        // Build / refresh. Existing vifs are kept, EXCEPT when their relay
        // endpoint, dial port, or vif address drifted: the relay re-allocates
        // its per-uplink ports on restart, so a vif left "as-is" would keep
        // dialing the old (now-dead) port and never reach the relay. A vif
        // whose UDP/TUN transport died (relay restart, dropped leg, socket
        // errors out) is ALSO rebuilt: the reconcile is the only thing that
        // notices `isRunning() === false`, so a silently-dead path recovers
        // on the pass that first observes it.
        for (const [uplink, d] of desired) {
            let existing = vifs.get(uplink);
            // The userspace transport can stay "running" while the kernel TUN
            // netdev is gone (an external `ip link del`, a modem-driven reset,
            // a network-manager teardown). Such a vif is bookkeeping fiction:
            // its uplink registration points the SRTLA sender at an address it
            // can never bind. Force a teardown so the rebuild below (and the
            // registration cleanup in `syncVifUplinks`) converge on reality.
            if (existing && !(await netdevExists(existing.name))) {
                log.warn(
                    `${existing.name}'s TUN netdev is gone — tearing the vif down to rebuild it`,
                );
                await teardownVif(uplink);
                existing = undefined;
            }
            // A vif whose dial endpoint, port and vif IP are unchanged and
            // whose transport is alive is kept. The only field that may drift
            // WITHOUT a rebuild is `relayId` — the relay identity the network
            // card groups the tunnel under. When the boot race resolves (a
            // late announce re-keys the offer to the canonical host) the
            // endpoint/port/vif IP are identical, so we update `relayId` in
            // place: tearing the TUN down and recreating it would drop a live
            // path (the SRTLA balancer disables the uplink on the brief
            // outage) for a pure identity change.
            if (
                existing &&
                existing.port === d.spec.udpPort &&
                existing.endpoint === d.spec.endpoint &&
                existing.localIp === d.spec.peerAddr &&
                existing.vif.isRunning()
            ) {
                if (existing.relayId !== d.relayId) {
                    log.info(
                        `${existing.name} relay re-keyed in place ${existing.relayId} → ${d.relayId}`,
                    );
                    existing.relayId = d.relayId;
                }
                continue;
            }
            if (existing && !existing.vif.isRunning())
                log.warn(
                    `${existing.name} is not running — rebuilding the vif`,
                );
            await teardownVif(uplink);
            await ensureVif(uplink, d.spec, d.relayId, d.relayIndex);
        }
    } catch (e) {
        log.warn(`reconcile failed: ${String(e)}`);
    } finally {
        inFlight = false;
    }
}

/**
 * The source IP the host uses to reach `endpoint` (`ip route get` → `src X`).
 * The vif's outer-UDP socket MUST bind to a routable transport address (this),
 * not the private `10.*.x.2` vif IP: if it bound to the vif IP, the relay
 * would have no route back to it and replies (keepalives + data) would vanish.
 */
async function transportSourceIp(
    endpoint: string,
): Promise<string | undefined> {
    try {
        const { stdout } = await commandRunner("ip", "route", "get", endpoint);
        return routeSrc(stdout);
    } catch {
        return undefined;
    }
}

/** Whether the kernel still has the vif's TUN netdev. Best-effort: a runner
 * that fails or cannot answer is treated as "exists" — a false negative here
 * would tear down a healthy vif, which is worse than missing a dead one
 * (the srtla module's liveness withholding covers the residue). */
async function netdevExists(name: string): Promise<boolean> {
    try {
        const { exitCode } = await commandRunner(
            "ip",
            "link",
            "show",
            "dev",
            name,
        );
        return exitCode === 0;
    } catch {
        return true;
    }
}

async function ensureVif(
    uplink: string,
    spec: CtrlinkTunnelSpec,
    relayId: string,
    relayIndex: number,
): Promise<void> {
    // The relay's spec name is `rtltun-<if>`; the encoder's netdev is named
    // `rltun<relayIndex>_<if>` so a second relay exposing the same uplink name
    // (e.g. `eth0`) can't collide with the first.
    const name = encoderVifName(relayIndex, uplink);
    // The source-route table is namespaced per relay (the relay's slot
    // `uplinkIndex` repeats across relays exposing the same uplink), so the
    // second relay's vif gets a distinct table — not a conflicting `default
    // dev` in the first relay's table.
    const table = vifSourceTable(
        encoderVifTableOrdinal(relayIndex, spec.uplinkIndex),
    );
    const listenPort = TUNNEL_LISTEN_BASE + spec.uplinkIndex;

    // The vif TUN + datagram socket (dials the relay, keeps the peer alive).
    // `bindAddress` pins the outer socket to the transport source IP so the
    // relay can route replies back (see `transportSourceIp`).
    const vif = await vifFactory({
        name,
        localIp: spec.peerAddr,
        prefixLength: spec.prefix,
        relay: { host: spec.endpoint, port: spec.udpPort },
        bindAddress: await transportSourceIp(spec.endpoint),
        mtu: spec.mtu ?? 1400,
    });
    await vif.start();

    // Per-vif source route (+ the outer-UDP transport-isolation route).
    await applyVifSourceRoute(commandRunner, {
        name,
        vifIp: spec.peerAddr,
        table,
    });
    await commandRunner(
        "ip",
        "route",
        "replace",
        `${spec.endpoint}/32`,
        "dev",
        transportDev,
        "table",
        String(table),
    );

    vifs.set(uplink, {
        relayId,
        name,
        uplink,
        index: spec.uplinkIndex,
        localIp: spec.peerAddr,
        listenPort,
        table,
        endpoint: spec.endpoint,
        port: spec.udpPort,
        vif,
    });
    log.info(
        `${name} up (${spec.peerAddr}) → relay ${spec.endpoint}:${spec.udpPort}`,
    );
}

async function teardownVif(uplink: string): Promise<void> {
    const v = vifs.get(uplink);
    if (!v) return;
    vifs.delete(uplink);
    try {
        await v.vif.stop();
    } catch {
        // best effort: the socket may already be closed.
    }
    // Routing is best effort (a half-provisioned vif is normal to tear down).
    try {
        await commandRunner(
            "ip",
            "route",
            "del",
            `${v.endpoint}/32`,
            "table",
            String(v.table),
        );
    } catch {
        /* ignore */
    }
    try {
        await removeVifSourceRoute(commandRunner, {
            name: v.name,
            vifIp: v.localIp,
            table: v.table,
        });
    } catch {
        /* ignore */
    }
}

async function teardownAll(): Promise<void> {
    for (const uplink of [...vifs.keys()]) await teardownVif(uplink);
}

/** Tear everything down (module stop / disable). */
export async function stopEncoderTunnels(): Promise<void> {
    await teardownAll();
}

/** A data-only snapshot; callers never see the transport handles. */
export function encoderVifSnapshot() {
    return Array.from(vifs.values(), (v) => ({
        relayId: v.relayId,
        uplink: v.uplink,
        name: v.name,
        localIp: v.localIp,
        listenPort: v.listenPort,
    }));
}

export function hasEncoderTunnels(): boolean {
    return vifs.size > 0;
}

// --- Test seams -------------------------------------------------------------

export function encoderTunnelStateForTest() {
    return { vifs: encoderVifSnapshot() };
}

/** Test reset: clear the reconcile state (vifs / config / in-flight guard).
 * The injectable seams (`vifFactory` / `commandRunner`) are left alone — the
 * test's `afterEach` owns clearing them, and a reset that clobbered them would
 * undo a factory the test injected in `setup`. */
export function resetEncoderTunnelTestState(): void {
    vifs.clear();
    configured = false;
    transportDev = "eth0";
    inFlight = false;
    inFlightSince = 0;
}
