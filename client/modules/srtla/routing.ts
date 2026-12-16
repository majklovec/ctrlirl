/*
 * SRTLA engine: the per-source routing tables (`ip rule`/`ip route`), the
 * SRTLA uplinks file (the bond source IPs it dials) and the main-table
 * default-route failover.
 *
 * Runs only on the SRTLA leg owner (the encoder): the source tables exist so
 * each bonded uplink carries its own share of the SRTLA traffic, and the
 * uplinks file tells the SRTLA sender which source IPs to dial from. A relay-side
 * box needs none of this (its network module stays at interface detection +
 * the bond selection).
 *
 * Bound by the srtla module at discovery (`bindSrtlaCore`): the core bag
 * supplies the dry-run aware `ip` runner and atomic writes; the
 * `network.interfaces` capability supplies detection, the bond selection and
 * the monitor's debounced reconciles + self-generated-event classification.
 */

import { resolve4 } from "node:dns/promises";
import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli } from "@shared/args";
import { isCtrlinkTun } from "@shared/ctrlink_discovery";
import { ipQuery } from "@shared/ip";
import { routeDev, routeSrc } from "@shared/ip_route";
import { sectionLogger } from "@shared/logger";
import { errorMessage } from "@shared/util";
import type { ModuleCore } from "../../backend/module_core";
import { leaselessGateway, networkCidr } from "./route_addresses";
import type { Iface, NetworkInterfaces, ReconfigureResult } from "./types";

const log = sectionLogger("srtla");

export { setIpQueryForTest } from "@shared/ip";
export { leaselessGateway } from "./route_addresses";

export const { uplinks: UPLINKS_FILE } = cli({
    uplinks: {
        type: "string",
        env: "UPLINKS_FILE",
        default: join(tmpdir(), "srtla_ips.txt"),
    },
}).parseSync();
const FAILOVER_INTERVAL_MS = 2000;
/** How often the uplinks file is re-pushed from the live bond. The event
 * paths (netlink monitor, manual reconciles) can miss a change (an interface
 * that comes up after boot, a reconcile that ran during a transient down
 * window, a wedged event loop) and nothing else re-derives the file — the
 * periodic resync is what heals a stale file. Cheap: it only writes when the
 * content differs from disk. */
const UPLINKS_RESYNC_INTERVAL_MS = 5000;
const CONNECTIVITY_HOST = "www.gstatic.com";
const CONNECTIVITY_PATH = "/generate_204";
const CONNECTIVITY_TIMEOUT_MS = 2000;

let core: ModuleCore;
let netIfaces: NetworkInterfaces;

/** The uplinks file path (test seam: parallel test files point it at a
 * fixture so two workers never write the real `/tmp/srtla_ips.txt` at once). */
let uplinksFilePath = UPLINKS_FILE;
export function setUplinksFileForTest(path: string | null): void {
    uplinksFilePath = path ?? UPLINKS_FILE;
}

export function bindSrtlaCore(c: ModuleCore, net: NetworkInterfaces): void {
    core = c;
    netIfaces = net;
}

const TABLE_BASE = 100;
/** Priority for our per-source rules. Must sit well above NetworkManager's
 * per-interface rules (it installs them near 32760–32765, which take the
 * source first and would bypass our tables entirely). */
const SOURCE_RULE_PRIORITY = 100;

/** A FIFO lock: the returned runner executes its operations one at a time. */
function serialLock(): <T>(operation: () => Promise<T>) => Promise<T> {
    let queue: Promise<void> = Promise.resolve();
    return async (operation) => {
        const previous = queue;
        let release!: () => void;
        queue = new Promise<void>((resolve) => {
            release = resolve;
        });
        await previous;
        try {
            return await operation();
        } finally {
            release();
        }
    };
}

const withRoutingLock = serialLock();
/** Serializes uplinks-file writes. Taken inside the routing lock by
 * `reconfigure`, never the other way round. */
const withUplinksLock = serialLock();

/** Dry-run aware `ip` (the core prints instead of running under --dry-run). */
const ip = (args: string[], ignoreError = false): Promise<string> =>
    core.run("ip", args, ignoreError);

async function getGateway(iface: string): Promise<string | null> {
    const out = await ip(["route", "show", "default", "dev", iface], true);
    return out.match(/via\s+(\S+)/)?.[1] ?? null;
}

/** Gateway from the ISC `dhclient` lease, the router the server actually
 * handed the interface. The right source for RNDIS/NDIS modem-ethernet
 * uplinks — e.g. a USB LTE modem on usb0 whose `192.168.8.x/24` LAN gateway
 * is DHCPed, so it is absent from the main table and has no ModemManager
 * bearer. Returns the first `option routers` of the newest lease for
 * `address` (`null` when the file is absent or has no matching lease). */
async function dhcpLeaseGateway(
    iface: string,
    address: string,
): Promise<string | null> {
    const text = await Bun.file(`/var/lib/dhcp/dhclient.${iface}.leases`)
        .text()
        .catch(() => null);
    if (!text) return null;
    const addrRe = new RegExp(
        `fixed-address\\s+${address.replace(/\./g, "\\.")}\\s*;`,
    );
    // dhclient appends the newest lease last; walk blocks and keep the last match.
    let routers: string | null = null;
    for (const block of text.split(/^lease\s*\{/m)) {
        if (!addrRe.test(block)) continue;
        const match = block.match(/option\s+routers\s+([0-9.]+)/);
        if (match) routers = match![1];
    }
    return routers;
}

// ----------------------------------------------------------------------
// Routing tables
// ----------------------------------------------------------------------
interface RoutePlanEntry {
    iface: string;
    ip: string;
    prefix: number;
    gateway: string | null;
    table: number;
}

async function cleanupTables(count: number): Promise<void> {
    const safe = Math.min(count, TUNNEL_TABLE_BASE - TABLE_BASE);
    for (let i = 0; i < safe; i++) {
        const table = String(TABLE_BASE + i);
        await ip(["rule", "del", "lookup", table], true);
        await ip(["route", "flush", "table", table], true);
    }
}

async function setupSourceRouting({
    iface,
    ip: addr,
    prefix,
    gateway,
    table,
}: RoutePlanEntry): Promise<void> {
    const tableStr = String(table);
    const network = networkCidr(addr, prefix);
    // High priority so this source's table is consulted before NetworkManager's
    // per-interface rules (near 32760) would otherwise bypass it.
    await ip([
        "rule",
        "add",
        "from",
        addr,
        "lookup",
        tableStr,
        "priority",
        String(SOURCE_RULE_PRIORITY),
    ]);
    await ip([
        "route",
        "add",
        network,
        "dev",
        iface,
        "scope",
        "link",
        "table",
        tableStr,
    ]);
    await ip([
        "route",
        "add",
        "default",
        ...(gateway ? ["via", gateway] : []),
        "dev",
        iface,
        "table",
        tableStr,
    ]);
    await ip(["route", "add", network, "dev", iface, "scope", "link"], true);
}

// Highest number of tables we have ever populated, so shrinking selections
// get their stale tables cleaned and monitor events for them are recognised.
let managedTableCount = 0;
let lastAppliedPlan: string | null = null;
let lastAppliedPlanEntries: RoutePlanEntry[] = [];

// Tunnel vif egress tables live at 201+ (`tunnelRouteTable`); they must never
// fall inside our managed range, or a reconfigure would flush them.
const TUNNEL_TABLE_BASE = 201;

const isManagedTable = (table: number): boolean =>
    table >= TABLE_BASE &&
    table < TUNNEL_TABLE_BASE &&
    table < TABLE_BASE + Math.max(managedTableCount, 1);

/**
 * Seed `managedTableCount` from the live `ip rule` tables. After a process
 * restart the in-memory counter is 0, so monitor events for tables this
 * process has not re-applied yet would look foreign until the next full
 * re-apply — recognising them keeps the monitor quiet.
 */
export async function seedManagedTableCount(): Promise<void> {
    try {
        const rules = await ipQuery(["rule", "show"]);
        for (const match of rules.matchAll(/\blookup (\d+)\b/g)) {
            const table = parseInt(match[1], 10);
            // Never count tunnel egress tables (201+) — they belong to the
            // udpip transport, not to our source-routing tables.
            if (table >= TABLE_BASE && table < TUNNEL_TABLE_BASE)
                managedTableCount = Math.max(
                    managedTableCount,
                    table - TABLE_BASE + 1,
                );
        }
    } catch {}
}

async function routingIntact(plan: RoutePlanEntry[]): Promise<boolean> {
    const rules = await ipQuery(["rule", "show"]);
    for (const p of plan) {
        if (
            !new RegExp(
                `from ${p.ip.replace(/\./g, "\\.")} lookup ${p.table}\\b`,
            ).test(rules)
        )
            return false;
        const routes = await ipQuery([
            "route",
            "show",
            "table",
            String(p.table),
        ]);
        if (!/^default\b/m.test(routes)) return false;
    }
    return true;
}

async function applyRouting(plan: RoutePlanEntry[]): Promise<boolean> {
    const signature = JSON.stringify(plan);
    if (signature === lastAppliedPlan && (await routingIntact(plan))) {
        lastAppliedPlanEntries = plan;
        return false;
    }

    lastAppliedPlan = null;
    lastAppliedPlanEntries = [];
    await cleanupTables(Math.max(managedTableCount, plan.length));
    managedTableCount = Math.max(managedTableCount, plan.length);
    for (const p of plan) await setupSourceRouting(p);
    lastAppliedPlan = signature;
    lastAppliedPlanEntries = plan;
    return true;
}

// ----------------------------------------------------------------------
// Main-table default-route failover
// ----------------------------------------------------------------------
let failoverTimer: ReturnType<typeof setInterval> | null = null;
let failoverBusy = false;

export const isFailoverRunning = (): boolean => failoverTimer !== null;

function probeAddress(
    address: string,
    localAddress?: string,
): Promise<boolean> {
    return new Promise((resolve) => {
        const socket = createConnection({
            host: address,
            port: 80,
            ...(localAddress ? { localAddress } : {}),
        });
        let settled = false;
        let response = "";
        const finish = (reachable: boolean): void => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve(reachable);
        };

        socket.setTimeout(CONNECTIVITY_TIMEOUT_MS, () => finish(false));
        socket.once("connect", () => {
            socket.write(
                `GET ${CONNECTIVITY_PATH} HTTP/1.1\r\nHost: ${CONNECTIVITY_HOST}\r\nConnection: close\r\n\r\n`,
            );
        });
        socket.on("data", (chunk: Buffer) => {
            response += chunk.toString("ascii");
            const lineEnd = response.indexOf("\r\n");
            if (lineEnd !== -1) {
                finish(
                    /^HTTP\/\d(?:\.\d)? 204(?:\s|$)/.test(
                        response.slice(0, lineEnd),
                    ),
                );
            }
        });
        socket.once("error", () => finish(false));
        socket.once("close", () => finish(false));
    });
}

async function checkConnectivity(
    addresses: string[],
    localAddress?: string,
): Promise<boolean> {
    if (core.config.DRY_RUN) return true;
    const results = await Promise.all(
        addresses.map((address) => probeAddress(address, localAddress)),
    );
    return results.some(Boolean);
}

async function tableDefaultRoute(table: number): Promise<string | null> {
    const out = await ip(
        ["route", "show", "table", String(table), "default"],
        true,
    );
    return out.trim().split("\n")[0]?.trim() || null;
}

async function accessPointInterfaces(): Promise<Set<string>> {
    const output = await core.run("iw", ["dev"], true);
    return new Set(
        output.split(/(?=^\s*Interface\s)/m).flatMap((section) => {
            const iface = section.match(/^\s*Interface\s+(\S+)/m)?.[1];
            return iface && /^\s*type AP\s*$/m.test(section) ? [iface] : [];
        }),
    );
}

async function clearMainDefaultRoutes(): Promise<void> {
    const routes = await ip(["route", "show", "default"], true);
    const count = routes.trim() ? routes.trim().split("\n").length : 0;
    for (let i = 0; i < count; i++) {
        await ip(["route", "del", "default"]);
    }
}

async function enforceDefaultRoute(): Promise<void> {
    if (failoverBusy || core.config.DRY_RUN) return;
    failoverBusy = true;
    try {
        await withRoutingLock(async () => {
            let addresses: string[];
            try {
                addresses = await resolve4(CONNECTIVITY_HOST);
            } catch (err: unknown) {
                log.warn(
                    `[failover] DNS lookup failed for ${CONNECTIVITY_HOST}: ${errorMessage(err)}`,
                );
                return;
            }
            if (addresses.length === 0) return;

            // Keep the main default on a wired eth* uplink even while it is
            // healthy: this loop is otherwise reactive (it only fires when
            // connectivity drops), so without the eth check the default can stay
            // parked on a modem (usb*/wwan*) forever. Re-evaluate whenever the
            // current default is not on an eth* interface.
            const defaultIface = (await defaultRouteDetails())?.iface;
            const defaultOnEthernet = defaultIface?.startsWith("eth") ?? false;
            if ((await checkConnectivity(addresses)) && defaultOnEthernet)
                return;

            const selected = netIfaces.selected(await netIfaces.detect());
            const plan = lastAppliedPlanEntries;
            if (
                plan.length !== selected.length ||
                plan.some(
                    (entry, idx) =>
                        entry.iface !== selected[idx]?.iface ||
                        entry.ip !== selected[idx]?.ip,
                )
            ) {
                return;
            }

            const seenIps = new Set<string>();
            const accessPoints = await accessPointInterfaces();
            // Prefer wired ethernet (eth*) for the main default route: cellular
            // uplinks are cheaper to conserve and should only take the default
            // when no ethernet uplink is reachable. Stable sort keeps detection
            // order within each group, so the first reachable eth* wins.
            const candidates = selected
                .flatMap((entry, idx) => {
                    if (seenIps.has(entry.ip)) return [];
                    seenIps.add(entry.ip);
                    if (accessPoints.has(entry.iface)) return [];
                    const appliedEntry = plan[idx];
                    return appliedEntry ? [{ entry, appliedEntry }] : [];
                })
                .sort(
                    (a, b) =>
                        Number(b.entry.iface.startsWith("eth")) -
                        Number(a.entry.iface.startsWith("eth")),
                );
            if (candidates.length === 0) return;
            const reachability = await Promise.all(
                candidates.map(({ entry }) =>
                    checkConnectivity(addresses, entry.ip),
                ),
            );
            const winnerIndex = reachability.findIndex(Boolean);
            if (winnerIndex === -1) return;
            const winner = candidates[winnerIndex];
            if (!winner) return;

            const currentInterfaces = await netIfaces.detect();
            if (
                !currentInterfaces.some(
                    (iface) =>
                        iface.iface === winner.entry.iface &&
                        iface.ip === winner.entry.ip,
                )
            ) {
                return;
            }

            const route = await tableDefaultRoute(winner.appliedEntry.table);
            if (!route) {
                log.warn(
                    `[failover] table ${winner.appliedEntry.table} has no default route`,
                );
                return;
            }

            const routeArgs = route.split(/\s+/);
            const deviceIndex = routeArgs.indexOf("dev");
            if (
                routeArgs[0] !== "default" ||
                deviceIndex === -1 ||
                routeArgs[deviceIndex + 1] !== winner.entry.iface
            ) {
                log.warn(
                    `[failover] unexpected default route in table ${winner.appliedEntry.table}: ${route}`,
                );
                return;
            }

            // Already in place: re-adding would churn netlink (and re-trigger
            // the monitor on every tick) for no effect.
            const main = (await ip(["-4", "route", "show", "default"], true))
                .split("\n")
                .find((line) => !line.includes("table"));
            if (main === route) return;

            await clearMainDefaultRoutes();
            await ip(["route", "add", ...routeArgs]);
            log.info(
                `[failover] main default route -> ${winner.entry.iface} (table ${winner.appliedEntry.table})`,
            );
            core.notifyStateChange();
        });
    } finally {
        failoverBusy = false;
    }
}

export function startDefaultRouteFailover(): void {
    if (failoverTimer) return;
    failoverTimer = setInterval(() => {
        void enforceDefaultRoute().catch((err: unknown) =>
            log.warn(`[failover] error: ${errorMessage(err)}`),
        );
    }, FAILOVER_INTERVAL_MS);
}

export function stopDefaultRouteFailover(): void {
    if (!failoverTimer) return;
    clearInterval(failoverTimer);
    failoverTimer = null;
}

// ----------------------------------------------------------------------
// Periodic uplinks-file resync
// ----------------------------------------------------------------------
let resyncTimer: ReturnType<typeof setInterval> | null = null;
/** Test seam: replace the resync interval (0 disables it). */
let resyncIntervalMs = UPLINKS_RESYNC_INTERVAL_MS;
export function setUplinksResyncIntervalForTest(ms: number): void {
    resyncIntervalMs = ms;
}
/** Test seam: run one resync tick on demand (deterministic healing). */
export async function runUplinksResyncOnceForTest(): Promise<void> {
    try {
        await syncUplinksAndNotify();
    } catch (err: unknown) {
        log.warn(`Uplinks resync failed: ${errorMessage(err)}`);
    }
}

/** Idempotently start the periodic uplinks-file resync: it re-derives the
 * file from the live selection + programmatic uplinks, so a stale file
 * (written during a transient down window, wiped /tmp, an external edit, a
 * missed event) converges within one interval. */
export function startUplinksResync(): void {
    if (resyncTimer) return;
    resyncTimer = setInterval(() => {
        // Best-effort: a failure is logged inside and never becomes fatal.
        void syncUplinksAndNotify().catch((err: unknown) =>
            log.warn(`Uplinks resync failed: ${errorMessage(err)}`),
        );
    }, resyncIntervalMs);
}

export function stopUplinksResync(): void {
    if (!resyncTimer) return;
    clearInterval(resyncTimer);
    resyncTimer = null;
}

/** The main-table default route (iface + source IP) — the failover's anchor. */
async function defaultRouteDetails(): Promise<{
    iface: string;
    ip: string | null;
} | null> {
    const route = await ip(["-4", "route", "get", "1.1.1.1"], true);
    const iface = routeDev(route);
    if (!iface) return null;
    return {
        iface,
        ip: routeSrc(route) ?? null,
    };
}

// ----------------------------------------------------------------------
// Reconfigure (routing + uplinks file)
// ----------------------------------------------------------------------
/** What a --dry-run would have written (it writes nothing, so the file cannot tell). */
let dryRunUplinks: string | null = null;

/**
 * Bring the uplinks file in line with the bond: the selected interfaces' IPs
 * plus the programmatic extras. The content is always derived from the live
 * selection and compared against the file on disk — never against a cached
 * copy or the file's previous lines — so a stale file (previous run, wiped
 * /tmp, external edit) is repaired by whichever path runs first.
 *
 * `known` reuses a detection the caller already did (`reconfigure`, so the
 * file matches the routing tables it just applied); otherwise the interfaces
 * are detected here.
 */
async function syncUplinksFile(known?: {
    all: Iface[];
    selected: Iface[];
}): Promise<{ ips: string[]; lines: string[]; changed: boolean }> {
    return withUplinksLock(async () => {
        // The IP list needs no modem details: skip the ModemManager lookups.
        const all = known?.all ?? (await netIfaces.detect([]));
        const live = new Set(all.map((i) => i.ip));
        const selected = known?.selected ?? netIfaces.selected(all);
        const ips = selected.map((i) => i.ip);
        const lines = uplinksLines(
            ips,
            all.filter((i) => !selected.includes(i)).map((i) => i.ip),
            live,
        );
        const content = lines.map((line) => `${line}\n`).join("");
        const onDisk = await Bun.file(uplinksFilePath)
            .text()
            .catch(() => null);
        const previous = core.config.DRY_RUN
            ? (dryRunUplinks ?? onDisk)
            : onDisk;
        const changed = previous !== content;
        logStaleExtras(all);
        if (!changed) return { ips, lines, changed };
        if (core.config.DRY_RUN) {
            dryRunUplinks = content;
            return { ips, lines, changed };
        }
        await core.writeFileAtomic(uplinksFilePath, content);
        log.info(
            lines.length
                ? `Uplinks file updated: ${lines.join(", ")}`
                : "Uplinks file cleared (no interfaces selected)",
        );
        return { ips, lines, changed };
    });
}

/** Sync the uplinks file and tell the SRTLA leg owners when it changed. */
async function syncUplinksAndNotify(): Promise<string[]> {
    const { lines, changed } = await syncUplinksFile();
    if (changed) await fireUplinksChanged();
    return lines;
}

const failure = (error: string): ReconfigureResult => ({
    ok: false,
    selected: [],
    uplinksFile: UPLINKS_FILE,
    ips: [],
    changed: false,
    error,
});

/** One source-routing table per selected interface, in selection order. */
function routePlan(selected: Iface[]): Promise<RoutePlanEntry[]> {
    return Promise.all(
        selected.map(
            async (
                { iface, ip: addr, prefix, gateway: bearerGateway },
                idx,
            ) => {
                // CtrLink TUNs (`rltun<R>_<if>`) carry their /32 peer
                // address on the netdev itself: every frame emitted on
                // the TUN reaches the relay leg, so a via-address is
                // neither needed nor legal. The kernel rejects an
                // off-link `via` with "Nexthop has invalid gateway" —
                // e.g. a main-table default parked on the TUN by
                // NetworkManager — so skip the whole resolution chain
                // and give the source table a plain `default dev
                // <tun>` route.
                const gateway = isCtrlinkTun(iface)
                    ? null
                    : // Resolve in priority order:
                      //  1. the ModemManager bearer gateway (cellular / wwan0),
                      //  2. an existing main-table default for the interface (ethernet),
                      //  3. the dhclient lease router (RNDIS/NDIS modem-ethernet — a
                      //     USB LTE modem on usb0 whose gateway is DHCPed, not in main
                      //     and has no MM bearer),
                      //  4. the subnet's first host (.1) as a last resort for a
                      //     lease-less RNDIS uplink.
                      (bearerGateway ??
                      (await getGateway(iface)) ??
                      (await dhcpLeaseGateway(iface, addr)) ??
                      leaselessGateway(addr, prefix));
                return {
                    iface,
                    ip: addr,
                    prefix,
                    gateway,
                    table: TABLE_BASE + idx,
                };
            },
        ),
    );
}

async function reconfigureLocked(): Promise<ReconfigureResult> {
    let selected: Iface[] = [];
    let ips: string[] = [];
    let changed = false;
    try {
        const all = await netIfaces.detect();
        // Convert a legacy include selection to the exclusion form once,
        // so a newly-appearing interface is bonded by default.
        await netIfaces.migrateSelection(all);
        selected = netIfaces.selected(all);

        // Only touch routing when needed: rewriting tables emits netlink
        // events that would otherwise re-trigger the monitor forever. An
        // empty selection flushes the managed tables.
        let routingError: unknown;
        try {
            await applyRouting(await routePlan(selected));
        } catch (err: unknown) {
            routingError = err;
        }
        // The file follows the selection even when the routing failed (an
        // interface flapping mid-apply at boot, ...): otherwise it would
        // keep whatever a previous run left behind.
        ({ ips, changed } = await syncUplinksFile({ all, selected }));

        // Interfaces / modem details may have changed even if the uplinks did not
        core.notifyStateChange();
        if (routingError !== undefined) throw routingError;
        return {
            ok: true,
            selected,
            uplinksFile: UPLINKS_FILE,
            ips,
            changed,
        };
    } catch (err: unknown) {
        return { ...failure(errorMessage(err)), selected, ips, changed };
    }
}

/**
 * Re-apply the source routing and the uplinks file from the live interfaces
 * and the bond selection. The uplinks-changed handlers run (after the routing
 * is in place) whenever the file content changed, whoever the caller is.
 */
export async function reconfigure(): Promise<ReconfigureResult> {
    const result = await withRoutingLock(reconfigureLocked);
    if (result.changed) await fireUplinksChanged();
    return result;
}

/**
 * Make sure the uplinks file exists and matches the bond selection before a
 * consumer reads it (a wiped /tmp, a file left by a previous run, ...).
 */
export async function ensureUplinksFile(): Promise<void> {
    try {
        const lines = await syncUplinksAndNotify();
        if (lines.length === 0) log.warn("No interfaces selected for bonding.");
    } catch (err: unknown) {
        log.warn(`Could not sync ${uplinksFilePath}: ${errorMessage(err)}`);
    }
}

// ----------------------------------------------------------------------
// Uplinks-changed handlers (the `network.uplinks.onChanged` capability)
// ----------------------------------------------------------------------
type UplinksChangedHandler = () => Promise<void>;

// One handler per SRTLA leg owner (the encoder) — it reloads its own
// the SRTLA sender. Registered over the `network.uplinks` capability.
const uplinksChangedHandlers = new Set<UplinksChangedHandler>();

/** Register an uplinks-changed handler (`network.uplinks.onChanged`); returns the unsubscribe. */
export function onUplinksChanged(handler: UplinksChangedHandler): () => void {
    uplinksChangedHandlers.add(handler);
    return () => uplinksChangedHandlers.delete(handler);
}

/** Run every registered handler; called whenever the uplinks file content changed. */
async function fireUplinksChanged(): Promise<void> {
    await Promise.all(
        [...uplinksChangedHandlers].map((handler) =>
            handler().catch((err: unknown) =>
                log.warn(
                    `Uplinks-changed handler failed: ${errorMessage(err)}`,
                ),
            ),
        ),
    );
}

// ----------------------------------------------------------------------
// Programmatic uplinks (the `add`/`remove`/`list` capability methods)
// ----------------------------------------------------------------------
type UplinkExtra = { source: string; label?: string };
/** Programmatic uplinks keyed by stable id (e.g. `ctrlink:tun:rltun0_eth0`). */
const extraUplinks = new Map<string, UplinkExtra>();

/** Ids of extras currently withheld for a dead source (log dedup: one
 * warning per registration until the source goes live again). */
const staleWarned = new Set<string>();

/** Warn once per registration whose source no live interface holds. A
 * stale extra is *withheld from the file* (see `uplinksLines`), never
 * fatal; when the interface returns with the same address the next
 * resync writes it back automatically — no re-registration needed. */
function logStaleExtras(all: Iface[]): void {
    const live = new Set(all.map((i) => i.ip));
    for (const [id, extra] of extraUplinks) {
        if (live.has(extra.source)) {
            staleWarned.delete(id);
            continue;
        }
        if (staleWarned.has(id)) continue;
        staleWarned.add(id);
        log.warn(
            `Uplink ${id} (${extra.source}) is stale — no interface holds the address; withheld from the uplinks file until it returns`,
        );
    }
}

/** The uplinks file line set = selected bond IPs + programmatic extras.
 * The file carries the extras' *source* IPs (the SRTLA sender binds them
 * locally and dials), never their ids; a source that is also a bonded IP
 * is written once. Two gates keep a registration from stalling the
 * consumer's data path:
 *  - **liveness** (`liveIps`): an extra whose source sits on no interface
 *    is withheld — the sender could never bind it (the incident this
 *    guards against: an LTE dongle unplugged, its `rltun0_*` TUN gone, the
 *    stale TUN IP failing `bind: cannot assign requested address` on every
 *    stream start). The registration itself is kept, so the address is
 *    written again within one resync interval after the interface returns
 *    with it. The set is optional: the pure derivation without a liveness
 *    view (unit tests) trusts the registrations as before.
 *  - **selection** (`unselectedIps`): the bond selection wins over a
 *    registration (an excluded CtrLink TUN the streamer re-registers on
 *    every start).
 * Exported as a test seam. */
export function uplinksLines(
    ips: string[],
    unselectedIps: string[] = [],
    liveIps?: ReadonlySet<string>,
): string[] {
    const merged = [
        ...ips,
        ...[...extraUplinks.values()]
            .map((e) => e.source)
            .filter((source) => !unselectedIps.includes(source))
            .filter((source) => liveIps === undefined || liveIps.has(source)),
    ];
    return merged.filter((ip, i, all) => all.indexOf(ip) === i);
}

/** Add (or replace, by id) a programmatic uplink; `onChanged` fires when the file changed. */
export async function addProgrammaticUplink(
    id: string,
    source: string,
    label?: string,
): Promise<void> {
    if (!id) throw new Error("uplink id is required");
    if (!/^\d+\.\d+\.\d+\.\d+$/.test(source))
        throw new Error(`uplink source ${JSON.stringify(source)} is not IPv4`);
    // No liveness gate here on purpose: the registration is remembered and
    // `syncUplinksAndNotify` below derives the file — which withholds a
    // source no interface holds until it appears (see `uplinksLines` +
    // `logStaleExtras`). Adding before the TUN's address is visible in a
    // detection pass therefore lands correctly within one resync interval,
    // and a source that goes away stops being written without dropping the
    // registration the owner still holds.
    extraUplinks.set(id, { source, label });
    await syncUplinksAndNotify();
}

/** Remove a programmatic uplink by id; no-op when the id is unknown. */
export async function removeProgrammaticUplink(id: string): Promise<void> {
    if (!extraUplinks.delete(id)) return;
    await syncUplinksAndNotify();
}

/** The currently registered programmatic uplinks (stable order by insertion). */
export function listProgrammaticUplinks(): Array<{
    id: string;
    source: string;
    label?: string;
}> {
    return [...extraUplinks.entries()].map(([id, e]) => ({
        id,
        source: e.source,
        label: e.label,
    }));
}

// ----------------------------------------------------------------------
// Self-generated netlink route events (the monitor's filter)
// ----------------------------------------------------------------------
// Route changes inside our own source-routing tables are self-inflicted.
// `ip monitor` prints the table by *name* when /etc/iproute2/rt_tables names
// one (e.g. belabox's "100 usb0"), so resolve names to IDs before filtering.
const RT_TABLES_FILE = "/etc/iproute2/rt_tables";
let rtTablesFile = RT_TABLES_FILE;
let rtTableIds: Map<string, number> | null = null;

/** Test seam: point the name → ID lookup at a fixture file (null restores the default). */
export function setRtTablesFileForTest(path: string | null): void {
    rtTablesFile = path ?? RT_TABLES_FILE;
    rtTableIds = null;
}

async function tableIdByName(name: string): Promise<number | undefined> {
    if (rtTableIds === null) {
        rtTableIds = new Map();
        const text = await readFile(rtTablesFile, "utf8").catch(() => "");
        for (const line of text.split("\n")) {
            if (line.trimStart().startsWith("#")) continue;
            const [id, name] = line.trim().split(/\s+/);
            if (id === undefined || name === undefined) continue;
            if (/^\d+$/.test(id)) rtTableIds.set(name, parseInt(id, 10));
        }
        // An empty read is not cached: the file may appear later, so a
        // missing mapping is re-read on the next miss.
        if (rtTableIds.size === 0) rtTableIds = null;
    }
    return rtTableIds?.get(name);
}

/** Whether a netlink route-event line came from one of our source tables. */
export async function isSelfGeneratedEvent(line: string): Promise<boolean> {
    const token = line.match(/\btable (\S+)/)?.[1];
    if (token === undefined) return false;
    if (/^\d+$/.test(token)) return isManagedTable(parseInt(token, 10));
    const id = await tableIdByName(token);
    return id !== undefined && isManagedTable(id);
}
