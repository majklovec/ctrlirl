/**
 * Device-side metrics service: owns the registry modules fill, pushes
 * snapshots to the control server over the shared device link, and renders
 * the text exposition for the local `GET /metrics` (see `api.ts`).
 *
 * Disabled with `CTRLIRL_METRICS_ENABLED=false` — start is a no-op and the
 * local endpoint returns 503 (rollback switch per the metrics doc).
 */

import { logger } from "../../shared/logger";
import {
	type GaugeHandle,
	MetricsRegistry,
	type MetricsReporterHandle,
	renderSample,
	startMetricsReporter,
} from "../../shared/metrics";
import { APP_VERSION } from "../../shared/version";
import { onRemoteOpen, sendRemoteFrame } from "./remote";

const NATIVE_INTERVAL_MS = 15_000;

export interface DeviceMetrics {
	registry: MetricsRegistry;
	enabled: boolean;
	/** Push one snapshot now (no-op when disabled). */
	flush: () => void;
	/** Prometheus text format of the current registry ("" when disabled). */
	render: () => string;
	stop: () => void;
}

let instance: DeviceMetrics | null = null;
let reporter: MetricsReporterHandle | null = null;
let offOpen: (() => void) | null = null;
let nativeTimer: ReturnType<typeof setInterval> | null = null;
let startedAt = 0;

/** The device's own gauges (info / uptime / cpu / memory), 15 s cadence. */
function startNativeMetrics(registry: MetricsRegistry, role: string): void {
	const info = registry.register({
		name: "ctrlirl_device_info",
		help: "Device identity (1 while the process is up).",
		type: "gauge",
		labelNames: ["role", "version"],
	}) as GaugeHandle;
	info.set(1, { role, version: APP_VERSION });

	const uptime = registry.register({
		name: "ctrlirl_device_uptime_seconds",
		help: "Device process uptime in seconds.",
		type: "gauge",
	}) as GaugeHandle;
	const cpu = registry.register({
		name: "ctrlirl_device_cpu_percent",
		help: "Process CPU usage percentage over the last interval.",
		type: "gauge",
	}) as GaugeHandle;
	const mem = registry.register({
		name: "ctrlirl_device_memory_rss_bytes",
		help: "Process resident set size in bytes.",
		type: "gauge",
	}) as GaugeHandle;

	let lastCpu = process.cpuUsage();
	let lastTick = Date.now();
	const tick = (): void => {
		const nowCpu = process.cpuUsage();
		const now = Date.now();
		const dtUs = Math.max(1, now - lastTick) * 1000;
		const busyUs =
			nowCpu.user - lastCpu.user + (nowCpu.system - lastCpu.system);
		lastCpu = nowCpu;
		lastTick = now;
		// 100 = one fully busy core.
		cpu.set(Math.max(0, (busyUs / dtUs) * 100));
		uptime.set((now - startedAt) / 1000);
		mem.set(process.memoryUsage().rss);
	};
	tick();
	// No `unref`: Bun's `Timeout.unref()` clears the timer, which would
	// silently freeze the native gauges.
	nativeTimer = setInterval(tick, NATIVE_INTERVAL_MS);
}

/**
 * Start the reporter and local renderer. `role` labels the device info
 * gauge added by the native-metrics phase. Idempotent while running.
 */
export function startDeviceMetrics(role: string): DeviceMetrics {
	if (instance) return instance;

	const enabled = process.env.CTRLIRL_METRICS_ENABLED !== "false";
	const registry = new MetricsRegistry();
	const render = (): string => {
		if (!enabled) return "";
		const lines = registry.serialize().map((s) => renderSample(s));
		return lines.length > 0 ? `${lines.join("\n")}\n` : "";
	};

	if (enabled) {
		startedAt = Date.now();
		startNativeMetrics(registry, role);
		reporter = startMetricsReporter(registry, {
			role,
			send: sendRemoteFrame,
		});
		offOpen = onRemoteOpen(() => reporter?.flush());
		logger.info("Metrics: reporter started (10 s push interval)");
	}

	const metrics: DeviceMetrics = {
		registry,
		enabled,
		flush: () => reporter?.flush(),
		render,
		stop: stopDeviceMetrics,
	};
	instance = metrics;
	return metrics;
}

/** Stop the reporter and release the link-open listener. Idempotent. */
export function stopDeviceMetrics(): void {
	if (nativeTimer) clearInterval(nativeTimer);
	nativeTimer = null;
	reporter?.stop();
	reporter = null;
	offOpen?.();
	offOpen = null;
	instance = null;
}

export function deviceMetrics(): DeviceMetrics | null {
	return instance;
}
