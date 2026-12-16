/*
 * The in-process metrics registry: record counters / gauges / histograms /
 * summaries by name with bounded label cardinality, serialize to the wire
 * snapshot type. Both the device process and the control server run one per
 * process; devices push their `serialize()` output, the server renders its
 * own (render.ts) plus the devices' into Prometheus text.
 *
 * Deliberately small and dependency-free (TODO/Prometheus.md §3.4): JSON
 * wire serialization and render-time label injection are the two things a
 * client library would not give us here.
 */
import type {
	MetricDefinition,
	MetricSample,
	SummarySample,
} from "@shared/metrics/types";

/** `ctrlirl_<module>_<name>` — enforced on registration. */
export const METRIC_NAME_RE = /^ctrlirl_[a-z0-9]+_[a-z0-9_]+$/;

/** Per-metric label-set cap; new sets beyond it are dropped (counted). */
export const MAX_DISTINCT_LABEL_SETS = 200;

/** A quantile estimate needs no more recent history than this. */
const SUMMARY_BUFFER_MAX = 10_000;

/** The default histogram bucket upper bounds (seconds-scale, prometheus-style). */
export const DEFAULT_HISTOGRAM_BUCKETS: readonly number[] = [
	0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
];

const DEFAULT_QUANTILES: readonly number[] = [0.5, 0.9, 0.99];

export interface CounterHandle {
	inc(value?: number, labels?: Record<string, string>): void;
}
export interface GaugeHandle {
	set(value: number, labels?: Record<string, string>): void;
	inc(value?: number, labels?: Record<string, string>): void;
	dec(value?: number, labels?: Record<string, string>): void;
}
export interface HistogramHandle {
	observe(value: number, labels?: Record<string, string>): void;
}
export interface SummaryHandle {
	observe(value: number, labels?: Record<string, string>): void;
}
export type MetricHandle =
	| CounterHandle
	| GaugeHandle
	| HistogramHandle
	| SummaryHandle;

interface ScalarSeries {
	kind: "scalar";
	labels: Record<string, string>;
	value: number;
}
interface HistogramSeries {
	kind: "histogram";
	labels: Record<string, string>;
	/** Bucket upper bounds (ascending); `counts[i]` is per-bucket, not cumulative. */
	thresholds: number[];
	counts: number[];
	sum: number;
	count: number;
}
interface SummarySeries {
	kind: "summary";
	labels: Record<string, string>;
	/** Ring of recent values (quantile estimates only); `sum`/`count` are exact. */
	values: number[];
	cursor: number;
	sum: number;
	count: number;
}
type AnySeries = ScalarSeries | HistogramSeries | SummarySeries;

interface MetricEntry {
	def: MetricDefinition;
	series: Map<string, AnySeries>;
}

/** One label set per key (sorted keys keep the key deterministic). */
function labelKey(labels: Record<string, string>): string {
	return Object.keys(labels)
		.sort()
		.map((k) => `${k}\u0000${labels[k]}`)
		.join("\u0001");
}

/** Linear-interpolated (type 7) quantile over an ascending value array. */
function quantile(sorted: number[], q: number): number {
	if (sorted.length === 0) return 0;
	const pos = (sorted.length - 1) * q;
	const lo = Math.floor(pos);
	const hi = Math.ceil(pos);
	if (lo === hi) return sorted[lo];
	return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo]);
}

export class MetricsRegistry {
	private metrics = new Map<string, MetricEntry>();
	/** Cardinality drops, surfaced in every snapshot (the cap's safety net). */
	private readonly droppedSamples: CounterHandle;

	constructor() {
		this.droppedSamples = this.register({
			name: "ctrlirl_metrics_dropped_samples_total",
			help: "Metric observations dropped for exceeding the label cardinality cap.",
			type: "counter",
			labelNames: ["reason"],
		}) as CounterHandle;
	}

	/**
	 * Register a metric by definition and return its recording handle.
	 * Throws on a bad name or a duplicate name.
	 */
	register(def: MetricDefinition): MetricHandle {
		if (!METRIC_NAME_RE.test(def.name))
			throw new Error(
				`invalid metric name ${JSON.stringify(def.name)}: must match ${METRIC_NAME_RE}`,
			);
		if (this.metrics.has(def.name))
			throw new Error(`duplicate metric name ${JSON.stringify(def.name)}`);
		const entry: MetricEntry = { def, series: new Map() };
		this.metrics.set(def.name, entry);
		switch (def.type) {
			case "counter":
				return {
					inc: (value = 1, labels = {}) => {
						const s = this.scalar(entry, labels);
						if (s) s.value += value;
					},
				};
			case "gauge":
				return {
					set: (value, labels = {}) => {
						const s = this.scalar(entry, labels);
						if (s) s.value = value;
					},
					inc: (value = 1, labels = {}) => {
						const s = this.scalar(entry, labels);
						if (s) s.value += value;
					},
					dec: (value = 1, labels = {}) => {
						const s = this.scalar(entry, labels);
						if (s) s.value -= value;
					},
				};
			case "histogram":
				return {
					observe: (value, labels = {}) => {
						const s = this.histogram(entry, labels);
						if (!s) return;
						s.sum += value;
						s.count += 1;
						for (let i = 0; i < s.thresholds.length; i++)
							if (value <= s.thresholds[i]) {
								s.counts[i]++;
								return;
							}
					},
				};
			case "summary":
				return {
					observe: (value, labels = {}) => {
						const s = this.summary(entry, labels);
						if (!s) return;
						s.sum += value;
						s.count += 1;
						if (s.values.length < SUMMARY_BUFFER_MAX) s.values.push(value);
						else {
							s.values[s.cursor] = value;
							s.cursor = (s.cursor + 1) % SUMMARY_BUFFER_MAX;
						}
					},
				};
		}
	}

	/** Every recorded series as wire samples (empty before the first record). */
	serialize(): MetricSample[] {
		const out: MetricSample[] = [];
		for (const { def, series } of this.metrics.values()) {
			for (const s of series.values()) {
				switch (s.kind) {
					case "scalar": {
						const type = def.type;
						if (type === "counter" || type === "gauge")
							out.push({
								type,
								name: def.name,
								help: def.help,
								labels: s.labels,
								value: s.value,
							});
						break;
					}
					case "histogram": {
						let running = 0;
						const buckets = s.thresholds.map((le, i) => {
							running += s.counts[i];
							return { le, count: running };
						});
						buckets.push({ le: Infinity, count: s.count });
						out.push({
							type: "histogram",
							name: def.name,
							help: def.help,
							labels: s.labels,
							buckets,
							sum: s.sum,
							count: s.count,
						});
						break;
					}
					case "summary": {
						const quantiles =
							def.type === "summary"
								? (def.quantiles ?? DEFAULT_QUANTILES)
								: DEFAULT_QUANTILES;
						const sorted = [...s.values].sort((a, b) => a - b);
						out.push({
							type: "summary",
							name: def.name,
							help: def.help,
							labels: s.labels,
							quantiles: [...quantiles]
								.sort((a, b) => a - b)
								.map((q) => ({ q, value: quantile(sorted, q) })),
							sum: s.sum,
							count: s.count,
						} satisfies SummarySample);
						break;
					}
				}
			}
		}
		return out;
	}

	/** The series count for one metric (tests / introspection). */
	seriesCount(name: string): number {
		return this.metrics.get(name)?.series.size ?? 0;
	}

	private scalar(
		entry: MetricEntry,
		labels: Record<string, string>,
	): ScalarSeries | null {
		const s = this.getOrCreateSeries(entry, labels);
		return s?.kind === "scalar" ? s : null;
	}

	private histogram(
		entry: MetricEntry,
		labels: Record<string, string>,
	): HistogramSeries | null {
		const s = this.getOrCreateSeries(entry, labels);
		return s?.kind === "histogram" ? s : null;
	}

	private summary(
		entry: MetricEntry,
		labels: Record<string, string>,
	): SummarySeries | null {
		const s = this.getOrCreateSeries(entry, labels);
		return s?.kind === "summary" ? s : null;
	}

	private getOrCreateSeries(
		entry: MetricEntry,
		labels: Record<string, string>,
	): AnySeries | null {
		const key = labelKey(labels);
		const existing = entry.series.get(key);
		if (existing) return existing;
		if (entry.series.size >= MAX_DISTINCT_LABEL_SETS) {
			this.droppedSamples.inc(1, { reason: "cardinality" });
			return null;
		}
		const s: AnySeries =
			entry.def.type === "histogram"
				? {
						kind: "histogram",
						labels,
						thresholds: [...(entry.def.buckets ?? DEFAULT_HISTOGRAM_BUCKETS)],
						counts: (entry.def.buckets ?? DEFAULT_HISTOGRAM_BUCKETS).map(
							() => 0,
						),
						sum: 0,
						count: 0,
					}
				: entry.def.type === "summary"
					? { kind: "summary", labels, values: [], cursor: 0, sum: 0, count: 0 }
					: { kind: "scalar", labels, value: 0 };
		entry.series.set(key, s);
		return s;
	}
}
