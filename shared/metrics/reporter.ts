/*
 * The device-side metrics reporter: build a `MetricsSnapshot` from a
 * registry on a fixed interval and push it as a `metrics.report` frame
 * over the device link. Process-agnostic — the client process supplies
 * the `send` (the outbound control-server link); the transport is a black
 * box (a frame dropped because the link is down is simply not rescheduled,
 * the next tick carries fresh data).
 */
import {
	type MetricsSnapshot,
	metricsReportFrame,
} from "@shared/metrics/protocol";
import type { MetricsRegistry } from "@shared/metrics/registry";

export interface MetricsReporterOptions {
	/** Push cadence. Default 10 s. */
	intervalMs?: number;
	/** The device role (rendered as the `role` label by the server). */
	role: string;
	/** Injectable clock (tests). */
	now?: () => number;
	/** Transport: send one frame. `false` when the link is down. */
	send: (frame: string) => boolean;
}

export interface MetricsReporterHandle {
	/** Stop the interval (the process is going away or metrics are disabled). */
	stop(): void;
	/** Force an immediate push (new connection, graceful shutdown). */
	flush(): void;
}

export function buildSnapshot(
	registry: MetricsRegistry,
	opts: {
		role: string;
		now: () => number;
		startedAt: number;
	},
): MetricsSnapshot {
	const { now } = opts;
	return {
		protocol: 1,
		timestamp: now(),
		uptimeSeconds: (now() - opts.startedAt) / 1000,
		role: opts.role,
		samples: registry.serialize(),
	};
}

export function startMetricsReporter(
	registry: MetricsRegistry,
	opts: MetricsReporterOptions,
): MetricsReporterHandle {
	const interval = opts.intervalMs ?? 10_000;
	const now = opts.now ?? Date.now;
	const startedAt = now();

	let stopped = false;

	const flush = (): void => {
		if (stopped) return;
		opts.send(
			metricsReportFrame(
				buildSnapshot(registry, { role: opts.role, now, startedAt }),
			),
		);
	};

	flush(); // once on start (the link may be down — the interval recovers)
	// No `unref`: Bun's `Timeout.unref()` clears the timer, which would
	// silently stop the periodic reports.
	const timer = setInterval(flush, interval);

	return {
		flush,
		stop: () => {
			stopped = true;
			clearInterval(timer);
		},
	};
}
