/*
 * Metric model shared by the device registry and the control server.
 *
 * Devices record into a `MetricsRegistry` and serialize `MetricSample`s
 * into a `MetricsSnapshot` (protocol.ts) over the device link; the control
 * server stamps `device_id`/`role` onto them and renders Prometheus text
 * (render.ts). The server is the only scrape target — devices never expose
 * a metrics HTTP port.
 */

export type MetricType = "counter" | "gauge" | "histogram" | "summary";

export interface MetricDefinitionBase {
	/** MUST match `/^ctrlirl_[a-z0-9]+_[a-z0-9_]+$/` (enforced by the registry). */
	name: string;
	help: string;
	/** Label names. Values are bounded strings — never label with user-controlled free-form values. */
	labelNames?: readonly string[];
}

export type MetricDefinition =
	| (MetricDefinitionBase & { type: "counter" })
	| (MetricDefinitionBase & { type: "gauge" })
	| (MetricDefinitionBase & { type: "histogram"; buckets?: readonly number[] })
	| (MetricDefinitionBase & { type: "summary"; quantiles?: readonly number[] });

export interface ScalarSample {
	type: "counter" | "gauge";
	name: string;
	help: string;
	labels: Record<string, string>;
	value: number;
}

export interface HistogramSample {
	type: "histogram";
	name: string;
	help: string;
	labels: Record<string, string>;
	/** Cumulative buckets; the last entry is `{ le: Infinity, count: total }`. */
	buckets: Array<{ le: number; count: number }>;
	sum: number;
	count: number;
}

export interface SummarySample {
	type: "summary";
	name: string;
	help: string;
	labels: Record<string, string>;
	/** Quantile estimates (`q` in (0, 1)); `sum`/`count` are exact totals. */
	quantiles: Array<{ q: number; value: number }>;
	sum: number;
	count: number;
}

export type MetricSample = ScalarSample | HistogramSample | SummarySample;
