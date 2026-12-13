/*
 * Cellular user-plane keepalive: periodically send one UDP packet out of every
 * connected modem's interface. Carriers release an idle bearer (and its NAT
 * mappings) after their inactivity timer. A small packet every 15 s is
 * intended to keep the bearer active; dual-stack bearers get a second probe
 * over IPv6. Results are pushed as the retained `modems.keepalive` event.
 */
import { cli, integer } from "../../../shared/args";
import type { Emit } from "../../../shared/contracts/backend_module";
import { errorMessage } from "../../../shared/util";
import { sendKeepalive } from "./keepalive_udp";
import type { ModemInfo, ModemKeepalive, ModemKeepaliveEvent } from "./types";

import { log } from "./log_client";
export const KEEPALIVE_EVENT = "modems.keepalive";
const {
	"modem-keepalive-ms": KEEPALIVE_INTERVAL_MS,
	"modem-keepalive-target": KEEPALIVE_TARGET,
	"modem-keepalive-port": KEEPALIVE_PORT,
	"modem-keepalive-v6-target": KEEPALIVE_TARGET6,
	"modem-keepalive-v6-port": KEEPALIVE_PORT6,
} = cli({
	"modem-keepalive-ms": {
		type: "number",
		env: "MODEM_KEEPALIVE_MS",
		default: 15_000,
		coerce: integer(5_000),
	},
	"modem-keepalive-target": {
		type: "string",
		env: "MODEM_KEEPALIVE_TARGET",
		default: "1.1.1.1",
	},
	"modem-keepalive-port": {
		type: "number",
		env: "MODEM_KEEPALIVE_PORT",
		default: 53,
		coerce: integer(1, 65535),
	},
	"modem-keepalive-v6-target": {
		type: "string",
		env: "MODEM_KEEPALIVE_V6_TARGET",
		default: "2606:4700:4700::1111",
	},
	"modem-keepalive-v6-port": {
		type: "number",
		env: "MODEM_KEEPALIVE_V6_PORT",
		default: 53,
		coerce: integer(1, 65535),
	},
}).parseSync();

interface KeepaliveDeps {
	detect: () => Promise<ModemInfo[]>;
	modemIface: (modem: ModemInfo) => Promise<string | null>;
	/** True when the bearer has a global IPv6 address (dual-stack probe gate). */
	hasGlobalIpv6?: (iface: string) => Promise<boolean>;
	emit: Emit;
	send?: typeof sendKeepalive;
	target?: string;
	port?: number;
	target6?: string;
	port6?: number;
	intervalMs?: number;
	now?: () => number;
}

/** One pass: send out of every connected modem and emit the results. */
export async function keepaliveTick(deps: KeepaliveDeps): Promise<void> {
	const target = deps.target ?? KEEPALIVE_TARGET;
	const port = deps.port ?? KEEPALIVE_PORT;
	const target6 = deps.target6 ?? KEEPALIVE_TARGET6;
	const port6 = deps.port6 ?? KEEPALIVE_PORT6;
	const now = deps.now ?? Date.now;
	const connected = (await deps.detect()).filter(
		(m) => m.state === "connected",
	);
	const send = deps.send ?? sendKeepalive;
	let probe6Armed = false;
	const keepalives = await Promise.all(
		connected.map(async (modem): Promise<ModemKeepalive> => {
			let iface: string | null = null;
			try {
				iface = await deps.modemIface(modem);
				if (!iface) throw new Error("no connected bearer interface");
				await send(iface, target, port);
				// A second probe over the v6 stack, so a dual-stack bearer
				// (CGNAT IPv4 + global IPv6) keeps both flows alive. A
				// failure here only means the v6 flow is down — not fatal
				// for the modem's keepalive.
				if (
					iface &&
					(await (deps.hasGlobalIpv6 ?? (async () => false))(iface))
				) {
					probe6Armed = true;
					try {
						await send(iface, target6, port6);
					} catch (err6: unknown) {
						log.warn(
							`IPv6 keepalive for modem #${modem.index} failed: ${errorMessage(err6)}`,
						);
					}
				}
				return { index: modem.index, iface, ok: true, at: now() };
			} catch (err: unknown) {
				log.warn(
					`keepalive for modem #${modem.index} failed: ${errorMessage(err)}`,
				);
				return { index: modem.index, iface, ok: false, at: now() };
			}
		}),
	);
	const payload: ModemKeepaliveEvent = {
		target,
		port,
		...(probe6Armed ? { target6, port6 } : {}),
		intervalMs: deps.intervalMs ?? KEEPALIVE_INTERVAL_MS,
		keepalives,
	};
	deps.emit(KEEPALIVE_EVENT, payload, { retain: true });
}

let timer: ReturnType<typeof setInterval> | null = null;
let generation = 0;

/** Start the periodic keepalive loop (idempotent); first send fires now. */
export function startModemKeepalive(deps: KeepaliveDeps): void {
	if (timer) return;
	const current = ++generation;
	let busy = false;
	const intervalMs = deps.intervalMs ?? KEEPALIVE_INTERVAL_MS;
	const tick = () => {
		if (busy) return;
		busy = true;
		void keepaliveTick({
			...deps,
			intervalMs,
			emit: (...args) => {
				if (generation === current) deps.emit(...args);
			},
		})
			.catch((err: unknown) =>
				log.warn(`keepalive error: ${errorMessage(err)}`),
			)
			.finally(() => {
				busy = false;
			});
	};
	log.info(
		`UDP keepalive to ${deps.target ?? KEEPALIVE_TARGET}:${deps.port ?? KEEPALIVE_PORT} ` +
			`(+${KEEPALIVE_TARGET6}:${KEEPALIVE_PORT6} on dual-stack bearers) ` +
			`every ${intervalMs}ms`,
	);
	tick();
	timer = setInterval(tick, intervalMs);
}

/** Stop the keepalive loop and drop the retained event. */
export function stopModemKeepalive(emit?: Emit): void {
	if (timer) clearInterval(timer);
	timer = null;
	generation++;
	emit?.(KEEPALIVE_EVENT, null, { retain: false });
}
