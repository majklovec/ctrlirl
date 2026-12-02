/**
 * Server-side metrics store: keeps the latest `MetricsSnapshot` per device
 * (scoped by project — a token only ever renders its own devices), marks
 * entries stale after a TTL, and renders the project's snapshot set into
 * Prometheus text with server-stamped `device_id`/`role` labels.
 *
 * Limits are enforced per report: a device that floods is rejected, not a
 * DoS vector (spec §7 — `MetricsReportError.reason` feeds
 * `ctrlirl_server_device_reports_rejected_total`).
 */
import {
	type MetricsSnapshot,
	parseMetricsReportFrame,
	renderSample,
} from "../../../../shared/metrics";

/** A report the store refuses; `reason` is the rejected-counter label. */
export class MetricsReportError extends Error {
	readonly reason: "protocol" | "samples" | "devices";
	constructor(reason: "protocol" | "samples" | "devices", message: string) {
		super(message);
		this.name = "MetricsReportError";
		this.reason = reason;
	}
}

interface Entry {
	deviceId: string;
	project: string;
	snapshot: MetricsSnapshot;
	receivedAt: number;
}

export interface DeviceMetricsStoreOptions {
	/** A device is stale (omitted from /metrics) after this silence. Default 60 s. */
	staleAfterMs?: number;
	maxSamplesPerReport?: number;
	maxDevices?: number;
	now?: () => number;
}

export interface DeviceMetricsStore {
	/**
	 * Ingest one device-link frame. Returns the snapshot on success; throws
	 * `MetricsReportError` for protocol / size violations.
	 */
	onReport(raw: unknown, deviceId: string, project: string): MetricsSnapshot;
	/** Fresh (non-stale) entries for a project. */
	fresh(project: string): ReadonlyMap<string, Entry>;
	/** Render the project's fresh snapshots as Prometheus text ("" if none). */
	render(project: string): string;
	/** Drop entries that outlived the TTL (maintenance sweep). */
	sweep(): number;
}

export function createDeviceMetricsStore(
	opts: DeviceMetricsStoreOptions = {},
): DeviceMetricsStore {
	const staleAfterMs =
		opts.staleAfterMs ??
		(Number(process.env.CTRLIRL_METRICS_STALE_MS) > 0
			? Number(process.env.CTRLIRL_METRICS_STALE_MS)
			: 60_000);
	const maxSamples = opts.maxSamplesPerReport ?? 5_000;
	const maxDevices = opts.maxDevices ?? 10_000;
	const now = opts.now ?? Date.now;

	const entries = new Map<string, Entry>();
	const key = (project: string, deviceId: string) =>
		`${project}\u0000${deviceId}`;

	return {
		onReport(raw, deviceId, project) {
			const snapshot = parseMetricsReportFrame(raw);
			if (!snapshot)
				throw new MetricsReportError(
					"protocol",
					`metrics report from "${deviceId}" is not a valid frame`,
				);
			if (snapshot.samples.length > maxSamples)
				throw new MetricsReportError(
					"samples",
					`metrics report from "${deviceId}" carries ${snapshot.samples.length} samples (max ${maxSamples})`,
				);
			if (entries.size >= maxDevices && !entries.has(key(project, deviceId)))
				throw new MetricsReportError(
					"devices",
					`metrics store is full (${maxDevices} devices); rejecting "${deviceId}"`,
				);
			entries.set(key(project, deviceId), {
				deviceId,
				project,
				snapshot,
				receivedAt: now(),
			});
			return snapshot;
		},

		fresh(project) {
			const out = new Map<string, Entry>();
			const cutoff = now() - staleAfterMs;
			for (const e of entries.values())
				if (e.project === project && e.receivedAt >= cutoff)
					out.set(e.deviceId, e);
			return out;
		},

		render(project) {
			const parts: string[] = [];
			for (const e of this.fresh(project).values())
				for (const sample of e.snapshot.samples)
					parts.push(
						renderSample(sample, {
							device_id: e.deviceId,
							role: e.snapshot.role,
						}),
					);
			return parts.length > 0 ? `${parts.join("\n")}\n` : "";
		},

		sweep() {
			const cutoff = now() - staleAfterMs;
			let dropped = 0;
			for (const [k, e] of entries)
				if (e.receivedAt < cutoff) {
					entries.delete(k);
					dropped++;
				}
			return dropped;
		},
	};
}
