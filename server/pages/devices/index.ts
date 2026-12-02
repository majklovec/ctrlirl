/*
 * The devices page module: registry + routes (server/) and the device list
 * page (client/, pages/). init builds the registry, publishes it as the
 * "devices" capability for other pages and the module control routes, and
 * fills the route plugin; start begins the maintenance sweep, which needs
 * the live server and so runs after listen.
 */
import { Elysia } from "elysia";
import type { PageModule, PageServices } from "../../core/contracts";
import { serverMetrics } from "../../core/metrics";
import {
	createDeviceMetricsStore,
	type DeviceMetricsStore,
	MetricsReportError,
} from "./backend/metrics_store";
import { createDevices } from "./backend/registry";
import { mountDeviceRoutes } from "./backend/routes";
import menu from "./frontend/menu";

const routes = new Elysia({ name: "page-devices" });
let devices: ReturnType<typeof createDevices> | undefined;
let metricsStore: DeviceMetricsStore | undefined;
const SWEEP_INTERVAL_MS = 60_000;

export default {
	id: "devices",
	menu,
	dependencies: ["projects"],
	backend: {
		routes,
		init: async (s: PageServices) => {
			// The device snapshots behind GET /metrics (project-scoped, TTL'd).
			metricsStore = createDeviceMetricsStore();
			devices = createDevices({
				publish: s.publish,
				// Device connect tokens resolve to a project (migration 0012);
				// in --no-auth mode auth.projectForToken returns the local id.
				projectForToken: s.auth.projectForToken,
				onMetricsReport: (msg, deviceId, project) => {
					try {
						metricsStore?.onReport(msg, deviceId, project);
					} catch (e) {
						if (e instanceof MetricsReportError) {
							// A rejected report is logged once here; the counter
							// (server metrics) carries the reason label.
							serverMetrics()?.deviceReportsRejected.inc(1, {
								reason: e.reason,
							});
							return;
						}
						throw e;
					}
				},
			});
			s.capabilities.provide("devices", devices);
			s.capabilities.provide("deviceMetrics", metricsStore);
			mountDeviceRoutes(routes, s, devices, metricsStore);
		},
		start: () => {
			devices?.startMaintenance();
			// Drop stale metric entries on a slow cadence.
			setInterval(() => metricsStore?.sweep(), SWEEP_INTERVAL_MS);
		},
	},
	frontend: {
		pages: ["device_list"],
	},
} satisfies PageModule;
