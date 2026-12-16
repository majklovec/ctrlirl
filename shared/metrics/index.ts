/*
 * The shared metrics kit: registry, wire protocol, reporter, renderer.
 *
 * Devices record into a `MetricsRegistry` and push `MetricsSnapshot` JSON
 * over the device link; the control server stamps identity labels, applies
 * staleness and renders Prometheus text on `/metrics`. No client library —
 * see TODO/Prometheus.md §3.4 for why this stays hand-rolled.
 */

export * from "@shared/metrics/protocol";
export type {
	CounterHandle,
	GaugeHandle,
	HistogramHandle,
	MetricHandle,
	SummaryHandle,
} from "@shared/metrics/registry";
export {
	DEFAULT_HISTOGRAM_BUCKETS,
	MAX_DISTINCT_LABEL_SETS,
	METRIC_NAME_RE,
	MetricsRegistry,
} from "@shared/metrics/registry";
export { escapeLabel, renderSample } from "@shared/metrics/render";
export {
	buildSnapshot,
	type MetricsReporterHandle,
	type MetricsReporterOptions,
	startMetricsReporter,
} from "@shared/metrics/reporter";
export * from "@shared/metrics/types";
