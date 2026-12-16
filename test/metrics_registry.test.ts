/*
 * shared/metrics: registry, protocol, reporter and renderer unit tests
 * (TODO/Prometheus.md §4.7 + the server-label-override rule from §7.3).
 */
import { describe, expect, test } from "bun:test";
import {
	type GaugeHandle,
	MAX_DISTINCT_LABEL_SETS,
	MetricsRegistry,
	metricsReportFrame,
	parseMetricsReportFrame,
	renderSample,
	startMetricsReporter,
} from "@shared/metrics/index";

describe("metrics registry", () => {
	test("counter increments and serializes", () => {
		const reg = new MetricsRegistry();
		const counter = reg.register({
			name: "ctrlirl_test_requests_total",
			help: "Requests.",
			type: "counter",
		}) as { inc(v?: number, labels?: Record<string, string>): void };
		counter.inc();
		counter.inc(2, { route: "/a" });
		const samples = reg.serialize();
		const all = samples.filter((s) => s.name === "ctrlirl_test_requests_total");
		expect(all).toHaveLength(2);
		const plain = all.find((s) => Object.keys(s.labels).length === 0);
		const labelled = all.find((s) => s.labels?.route === "/a");
		expect(plain?.type).toBe("counter");
		expect(plain && "value" in plain ? plain.value : undefined).toBe(1);
		expect(labelled && "value" in labelled ? labelled.value : undefined).toBe(
			2,
		);
	});

	test("gauge set/inc/dec", () => {
		const reg = new MetricsRegistry();
		const gauge = reg.register({
			name: "ctrlirl_test_gauge",
			help: "G.",
			type: "gauge",
		}) as GaugeHandle;
		gauge.set(5);
		inc(gauge, 2);
		gauge.inc();
		gauge.dec(7);
		const sample = reg.serialize().find((s) => s.name === "ctrlirl_test_gauge");
		expect(sample && "value" in sample ? sample.value : undefined).toBe(1);
	});

	test("histogram buckets are cumulative and +Inf equals count", () => {
		const reg = new MetricsRegistry();
		const hist = reg.register({
			name: "ctrlirl_test_duration_seconds",
			help: "D.",
			type: "histogram",
			buckets: [0.01, 0.05, 0.1],
		}) as { observe(v: number, labels?: Record<string, string>): void };
		hist.observe(0.005);
		hist.observe(0.03);
		hist.observe(0.03);
		hist.observe(0.5);
		const sample = reg
			.serialize()
			.find((s) => s.name === "ctrlirl_test_duration_seconds");
		expect(sample?.type).toBe("histogram");
		if (sample?.type !== "histogram") return;
		const buckets = sample.buckets.map((b) => [b.le, b.count]);
		expect(buckets).toEqual([
			[0.01, 1],
			[0.05, 3],
			[0.1, 3],
			[Infinity, 4],
		]);
		expect(sample.sum).toBeCloseTo(0.565);
		expect(sample.count).toBe(4);
	});

	test("summary quantiles are present with exact sum/count", () => {
		const reg = new MetricsRegistry();
		const sum = reg.register({
			name: "ctrlirl_test_summary_seconds",
			help: "S.",
			type: "summary",
		}) as { observe(v: number): void };
		for (let i = 1; i <= 100; i++) sum.observe(i / 100);
		const sample = reg
			.serialize()
			.find((s) => s.name === "ctrlirl_test_summary_seconds");
		expect(sample?.type).toBe("summary");
		if (sample?.type !== "summary") return;
		expect(sample.quantiles.map((q) => q.q)).toEqual([0.5, 0.9, 0.99]);
		expect(sample.quantiles[0].value).toBeCloseTo(0.5, 1);
		expect(sample.count).toBe(100);
		// sum of 0.01..1.00
		expect(sample.sum).toBeCloseTo(50.5, 5);
	});

	test("name regex rejects non-conforming names", () => {
		const reg = new MetricsRegistry();
		expect(() =>
			reg.register({ name: "foo_bar", help: "x", type: "gauge" }),
		).toThrow(/invalid metric name/);
		expect(() =>
			reg.register({ name: "ctrlirl_foo", help: "x", type: "gauge" }),
		).toThrow(/invalid metric name/);
	});

	test("duplicate metric names are rejected", () => {
		const reg = new MetricsRegistry();
		reg.register({ name: "ctrlirl_test_dup", help: "x", type: "gauge" });
		expect(() =>
			reg.register({ name: "ctrlirl_test_dup", help: "y", type: "counter" }),
		).toThrow(/duplicate metric name/);
	});

	test("cardinality cap drops new label sets and counts the drop", () => {
		const reg = new MetricsRegistry();
		const gauge = reg.register({
			name: "ctrlirl_test_capped",
			help: "x",
			type: "gauge",
		}) as GaugeHandle;
		for (let i = 0; i < MAX_DISTINCT_LABEL_SETS; i++)
			gauge.set(1, { k: `v${i}` });
		gauge.set(1, { k: "overflow" }); // 201st set: dropped
		gauge.set(2, { k: "v42" }); // existing set: updated
		const samples = reg.serialize();
		expect(samples.filter((s) => s.name === "ctrlirl_test_capped").length).toBe(
			MAX_DISTINCT_LABEL_SETS,
		);
		const dropped = samples.find(
			(s) => s.name === "ctrlirl_metrics_dropped_samples_total",
		);
		expect(dropped && "value" in dropped ? dropped.value : undefined).toBe(1);
	});

	test("empty registry serializes to the drop counter only when used", () => {
		const reg = new MetricsRegistry();
		expect(reg.serialize()).toEqual([]);
		// the internal drop counter has no series until it records
	});
});

function inc(gauge: GaugeHandle, by?: number): void {
	gauge.inc(by);
}

describe("metrics render", () => {
	const reg = () => new MetricsRegistry();

	test("counter renders HELP/TYPE/value and no braces without labels", () => {
		const r = reg();
		(
			r.register({
				name: "ctrlirl_test_plain",
				help: "Plain.",
				type: "counter",
			}) as { inc(v?: number): void }
		).inc(3);
		const out = renderSample(r.serialize()[0], {});
		expect(out).toBe(
			"# HELP ctrlirl_test_plain Plain.\n" +
				"# TYPE ctrlirl_test_plain counter\n" +
				"ctrlirl_test_plain 3\n",
		);
	});

	test("escapes quotes, backslashes and newlines in label values", () => {
		const out = renderSample(
			{
				type: "gauge",
				name: "ctrlirl_test_esc",
				help: "e",
				labels: { k: 'a"b\\c\nd' },
				value: 1,
			},
			{},
		);
		expect(out).toContain('k="a\\"b\\\\c\\nd"');
	});

	test("extra labels merge and override on a collision (server wins)", () => {
		const out = renderSample(
			{
				type: "counter",
				name: "ctrlirl_test_override",
				help: "o",
				labels: { device_id: "spoofed", foo: "x" },
				value: 2,
			},
			{ device_id: "real", role: "encoder" },
		);
		expect(out).toContain(
			'ctrlirl_test_override{device_id="real",foo="x",role="encoder"} 2',
		);
		expect(out).not.toContain("spoofed");
	});

	test("histogram renders cumulative buckets with +Inf, sum and count", () => {
		const out = renderSample(
			{
				type: "histogram",
				name: "ctrlirl_test_hist",
				help: "h",
				labels: {},
				buckets: [
					{ le: 0.01, count: 1 },
					{ le: Infinity, count: 4 },
				],
				sum: 1.5,
				count: 4,
			},
			{ device_id: "d1" },
		);
		const lines = out.split("\n");
		expect(lines).toContain(
			'ctrlirl_test_hist_bucket{device_id="d1",le="0.01"} 1',
		);
		expect(lines).toContain(
			'ctrlirl_test_hist_bucket{device_id="d1",le="+Inf"} 4',
		);
		expect(lines).toContain('ctrlirl_test_hist_sum{device_id="d1"} 1.5');
		expect(lines).toContain('ctrlirl_test_hist_count{device_id="d1"} 4');
		expect(out.endsWith("\n")).toBe(true);
	});

	test("summary renders quantile lines plus sum/count", () => {
		const out = renderSample(
			{
				type: "summary",
				name: "ctrlirl_test_sum",
				help: "s",
				labels: {},
				quantiles: [{ q: 0.5, value: 0.25 }],
				sum: 1,
				count: 4,
			},
			{},
		);
		expect(out).toContain('ctrlirl_test_sum{quantile="0.5"} 0.25');
		expect(out).toContain("ctrlirl_test_sum_sum 1");
		expect(out).toContain("ctrlirl_test_sum_count 4");
	});

	test("help text escaping (backslash + newline)", () => {
		const out = renderSample(
			{
				type: "gauge",
				name: "ctrlirl_test_help",
				help: "has \\ and\nnewline",
				labels: {},
				value: 0,
			},
			{},
		);
		expect(out).toContain("# HELP ctrlirl_test_help has \\\\ and\\nnewline");
	});
});

describe("metrics protocol", () => {
	test("frame round-trips through parseMetricsReportFrame", () => {
		const reg = new MetricsRegistry();
		(
			reg.register({ name: "ctrlirl_test_c", help: "c", type: "counter" }) as {
				inc(v?: number): void;
			}
		).inc(1);
		const frame = metricsReportFrame({
			protocol: 1,
			timestamp: 123,
			uptimeSeconds: 12.3,
			role: "encoder",
			samples: reg.serialize(),
		});
		const parsed = parseMetricsReportFrame(JSON.parse(frame));
		expect(parsed?.protocol).toBe(1);
		expect(parsed?.role).toBe("encoder");
		expect(parsed?.samples).toHaveLength(1);
	});

	test("rejects frames that are not valid metric reports", () => {
		expect(parseMetricsReportFrame({ type: "event", data: {} })).toBeNull();
		expect(parseMetricsReportFrame({ type: "metrics.report" })).toBeNull();
		expect(
			parseMetricsReportFrame({
				type: "metrics.report",
				data: {
					protocol: 99,
					timestamp: 1,
					uptimeSeconds: 1,
					role: "r",
					samples: [],
				},
			}),
		).toBeNull();
		expect(
			parseMetricsReportFrame({
				type: "metrics.report",
				data: {
					protocol: 1,
					timestamp: 1,
					uptimeSeconds: 1,
					role: "r",
					samples: [{ type: "gauge", name: "x", help: "h", labels: { a: 1 } }],
				},
			}),
		).toBeNull();
	});
});

describe("metrics reporter", () => {
	test("flush emits one frame; stop prevents further emits", () => {
		const reg = new MetricsRegistry();
		const sent: string[] = [];
		let now = 1_000;
		const handle = startMetricsReporter(reg, {
			role: "encoder",
			now: () => now,
			send: (f) => {
				sent.push(f);
				return true;
			},
		});
		expect(sent).toHaveLength(1); // immediate flush on start
		const frame = JSON.parse(sent[0]) as {
			type: string;
			data: { protocol: number; role: string; uptimeSeconds: number };
		};
		expect(frame.type).toBe("metrics.report");
		expect(frame.data.protocol).toBe(1);
		expect(frame.data.role).toBe("encoder");
		expect(frame.data.uptimeSeconds).toBeGreaterThanOrEqual(0);

		handle.flush();
		expect(sent).toHaveLength(2);
		handle.stop();
		handle.flush();
		expect(sent).toHaveLength(2); // stopped: no more
		now = now + 60_000;
	});

	test("interval ticks push fresh snapshots", () => {
		const reg = new MetricsRegistry();
		const counter = reg.register({
			name: "ctrlirl_tick_count",
			help: "t",
			type: "counter",
		}) as { inc(): void };
		const sent: string[] = [];
		let now = 0;
		const realSetInterval = setInterval;
		// Manual interval control: patch globally just for this test.
		const intervals = new Map<number, () => void>();
		let nextId = 1;
		(globalThis as Record<string, unknown>).setInterval = (fn: () => void) => {
			const id = nextId++;
			intervals.set(id, fn);
			return { unref() {}, id } as unknown as ReturnType<typeof setInterval>;
		};
		try {
			const handle = startMetricsReporter(reg, {
				role: "relay",
				intervalMs: 10_000,
				now: () => now,
				send: (f) => {
					sent.push(f);
					return true;
				},
			});
			counter.inc();
			now = 10_000;
			for (const fn of intervals.values()) fn();
			now = 20_000;
			for (const fn of intervals.values()) fn();
			expect(sent).toHaveLength(3); // start + 2 ticks
			const last = JSON.parse(sent[2]) as {
				data: { uptimeSeconds: number; samples: { name: string }[] };
			};
			expect(last.data.uptimeSeconds).toBe(20);
			expect(last.data.samples[0].name).toBe("ctrlirl_tick_count");
			handle.stop();
			for (const fn of intervals.values()) fn();
			expect(sent).toHaveLength(3);
		} finally {
			(globalThis as Record<string, unknown>).setInterval = realSetInterval;
		}
	});
});
