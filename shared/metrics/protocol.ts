/*
 * The metrics wire protocol: the snapshot a device pushes over the device
 * link and the frame that carries it.
 *
 * The frame rides the existing device WS vocabulary alongside
 * `hello`/`request`/`response`/`event`; `device_id` is never part of the
 * payload — the server stamps it from the authenticated connection.
 */
import type { MetricSample } from "./types";

export const METRICS_PROTOCOL_VERSION = 1 as const;

/** The device-link frame type for a metrics snapshot. */
export const METRICS_FRAME_TYPE = "metrics.report" as const;

export interface MetricsSnapshot {
	protocol: typeof METRICS_PROTOCOL_VERSION;
	/** Device clock. Informational only — the server uses its own clock for staleness. */
	timestamp: number;
	uptimeSeconds: number;
	role: string;
	samples: MetricSample[];
}

/** The `metrics.report` frame. */
export interface MetricsReportFrame {
	type: typeof METRICS_FRAME_TYPE;
	data: MetricsSnapshot;
}

/** Serialize a snapshot into the JSON frame the device link carries. */
export function metricsReportFrame(snapshot: MetricsSnapshot): string {
	return JSON.stringify({
		type: METRICS_FRAME_TYPE,
		data: snapshot,
	} satisfies MetricsReportFrame);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === "object" && !Array.isArray(v);

/**
 * Parse a device-link frame into a snapshot. Strict on purpose: this runs
 * on untrusted input from a device link, and the store enforces its own
 * limits on top. `null` when the frame is not a valid metrics report.
 */
export function parseMetricsReportFrame(raw: unknown): MetricsSnapshot | null {
	if (!isRecord(raw) || raw.type !== METRICS_FRAME_TYPE) return null;
	const data = raw.data;
	if (!isRecord(data)) return null;
	if (data.protocol !== METRICS_PROTOCOL_VERSION) return null;
	if (typeof data.timestamp !== "number" || !Number.isFinite(data.timestamp))
		return null;
	if (
		typeof data.uptimeSeconds !== "number" ||
		!Number.isFinite(data.uptimeSeconds)
	)
		return null;
	if (typeof data.role !== "string") return null;
	if (!Array.isArray(data.samples)) return null;
	for (const sample of data.samples) {
		if (!isRecord(sample)) return null;
		if (
			(sample.type !== "counter" &&
				sample.type !== "gauge" &&
				sample.type !== "histogram" &&
				sample.type !== "summary") ||
			typeof sample.name !== "string" ||
			typeof sample.help !== "string" ||
			!isRecord(sample.labels)
		)
			return null;
		for (const value of Object.values(sample.labels))
			if (typeof value !== "string") return null;
		if (sample.type === "counter" || sample.type === "gauge") {
			if (typeof sample.value !== "number" || !Number.isFinite(sample.value))
				return null;
		} else {
			if (
				typeof sample.sum !== "number" ||
				!Number.isFinite(sample.sum) ||
				typeof sample.count !== "number" ||
				!Number.isFinite(sample.count)
			)
				return null;
			if (sample.type === "histogram") {
				if (!Array.isArray(sample.buckets)) return null;
				for (const bucket of sample.buckets)
					if (
						!isRecord(bucket) ||
						typeof bucket.le !== "number" ||
						!Number.isFinite(bucket.le) ||
						typeof bucket.count !== "number" ||
						!Number.isFinite(bucket.count)
					)
						return null;
			} else if (!Array.isArray(sample.quantiles)) {
				return null;
			}
		}
	}
	return data as unknown as MetricsSnapshot;
}
