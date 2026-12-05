/*
 * Modems module: ModemManager integration — enumerate the modems, their
 * signal / operator / registration details, and the control actions
 * (enable / disable / connect / disconnect / reset). Serves the roles that
 * manage their uplinks through modems (relay, encoder, ctrlink_relay); the
 * network module enriches its interface list with `modems.source`.
 */

import type {
	BackendModule,
	Emit,
} from "../../../shared/contracts/backend_module";
import { sectionLogger } from "../../../shared/logger";
import type { GaugeHandle } from "../../../shared/metrics";
import {
	ApiError,
	optionalApn,
	optionalBoolean,
	optionalPassword,
	optionalPlmn,
	optionalRat,
	optionalRatList,
	optionalUsername,
	requireIndex,
} from "../../../shared/params";
import type { ModuleCore } from "../../backend/module_core";
import {
	KEEPALIVE_EVENT,
	startModemKeepalive,
	stopModemKeepalive,
} from "./keepalive";
import logWording from "./log";
import {
	bindModemManager,
	detectModems,
	gsmProfile,
	modemActiveNetworkIface,
	modemSource,
	performModemAction,
	pruneOrphanGsmConns,
	scanMobileNetworks,
	setupModemNetwork,
	startModemAutodial,
	stopModemAutodial,
} from "./modems";
import type { ModemInfo, ModemNetworkSetup } from "./types";

const log = sectionLogger("modems");

let core: ModuleCore;
let emit: Emit | undefined;

const modemStatus = async (): Promise<ModemInfo[]> => detectModems();

const MODEM_ACTIONS = [
	"enable",
	"disable",
	"connect",
	"disconnect",
	"reset",
] as const;

const registration: BackendModule<ModuleCore> = {
	kind: "device",
	id: "modems",
	title: "Modems",
	dependencies: [],
	methods: [
		"modems.list",
		"modems.enable",
		"modems.disable",
		"modems.reset",
		"modems.connect",
		"modems.disconnect",
		"modems.scan",
		"modems.profile",
		"modems.setup",
	],
	events: [KEEPALIVE_EVENT],
	log: logWording,
	bind(c) {
		core = c;
		bindModemManager(c);
	},
	async start(ctx) {
		core = ctx.core;
		bindModemManager(core);
		// Clear stale gsm profiles (no device-id / sim-id) so old autoconnect
		// connections don't keep dialing behind the active one.
		void pruneOrphanGsmConns().catch((err: unknown) =>
			log.warn(`orphan prune failed: ${String(err)}`),
		);
		// Keep every registered modem on the network: a persistent NM gsm
		// autoconnect profile dials on boot, and this re-dials on drop.
		startModemAutodial();
		// Send a small UDP packet out of each connected modem.
		emit = ctx.emit;
		if (!core.config.DRY_RUN) {
			// An IPv6 probe only makes sense on a dual-stack bearer: the
			// gate asks `ip` whether the netdev owns a global (non-link-local)
			// address. Best effort — a lookup failure just skips the probe.
			const hasGlobalIpv6 = (iface: string): Promise<boolean> =>
				core
					.run(
						"ip",
						["-6", "-o", "addr", "show", "dev", iface, "scope", "global"],
						true,
					)
					.then((out) => out.trim().length > 0)
					.catch(() => false);
			startModemKeepalive({
				detect: detectModems,
				modemIface: modemActiveNetworkIface,
				hasGlobalIpv6,
				emit: ctx.emit,
			});
		}
	},
	async stop() {
		stopModemAutodial();
		stopModemKeepalive(emit);
		emit = undefined;
	},
	async dispatch(method, p) {
		switch (method) {
			case "modems.list":
				return { modems: await modemStatus() };
			case "modems.scan": {
				const index = requireIndex(p);
				return { index, networks: await scanMobileNetworks(index) };
			}
			case "modems.profile": {
				const index = requireIndex(p);
				return { index, profile: (await gsmProfile(index)) ?? null };
			}
			case "modems.setup": {
				const index = requireIndex(p);
				const setup: ModemNetworkSetup = {
					plmn: optionalPlmn(p),
					operatorName:
						typeof p.operatorName === "string" ? p.operatorName : undefined,
					apn: optionalApn(p),
					username: optionalUsername(p),
					password: optionalPassword(p),
					allowRoaming: optionalBoolean(p, "allowRoaming"),
					autoConfig: optionalBoolean(p, "autoConfig"),
					allowedModes: optionalRatList(p),
					preferredMode: optionalRat(p),
				};
				const hasField = (Object.keys(setup) as (keyof ModemNetworkSetup)[])
					.filter((key) => key !== "operatorName")
					.some((key) => setup[key] !== undefined);
				if (!hasField)
					throw new ApiError(
						"at least one of plmn, apn, username, password, " +
							"allowRoaming, autoConfig, allowedModes or " +
							"preferredMode is required",
					);
				const result = await setupModemNetwork(index, setup);
				return {
					index,
					ok: result.ok,
					modes: result.modes,
				};
			}
			default: {
				const action = method.slice("modems.".length);
				if (!(MODEM_ACTIONS as readonly string[]).includes(action))
					throw new ApiError(`Unknown method: ${method}`, 404);
				const index = requireIndex(p);
				return {
					modemIndex: index,
					action,
					ok: await performModemAction(action, index),
				};
			}
		}
	},
	registerMetrics(registry) {
		const registered = registry.register({
			name: "ctrlirl_modems_registered",
			help: "1 while the modem is registered on a network.",
			type: "gauge",
			labelNames: ["index"],
		}) as GaugeHandle;
		const signal = registry.register({
			name: "ctrlirl_modems_signal_quality_percent",
			help: "Modem signal quality in percent (0-100).",
			type: "gauge",
			labelNames: ["index"],
		}) as GaugeHandle;
		const refresh = (): void => {
			void detectModems().then((modems) => {
				for (const modem of modems)
					registered.set(modem.state === "registered" ? 1 : 0, {
						index: String(modem.index),
					});
				for (const modem of modems)
					if (modem.signalQuality !== undefined)
						signal.set(modem.signalQuality, {
							index: String(modem.index),
						});
			});
		};
		refresh();
		// No `unref`: Bun's `Timeout.unref()` clears the timer, which would
		// silently stop the modem signal refresh.
		setInterval(refresh, 30_000);
	},
	async status() {
		return { modems: await modemStatus() };
	},
	/** Device-bound dashboard widgets the module renders. */
	dashboardWidgets: [{ type: "modems", defaultSize: { w: 4, h: 4 } }],
	services: { capabilities: { "modems.source": modemSource } },
};

export default registration;
