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
	MetricsRegistry,
	type MetricsReporterHandle,
	renderSample,
	startMetricsReporter,
} from "../../shared/metrics";
import { onRemoteOpen, sendRemoteFrame } from "./remote";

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
	reporter?.stop();
	reporter = null;
	offOpen?.();
	offOpen = null;
	instance = null;
}

export function deviceMetrics(): DeviceMetrics | null {
	return instance;
}
