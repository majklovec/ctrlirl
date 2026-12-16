import { afterAll, describe, expect, test } from "bun:test";
import {
	type CounterHandle,
	MetricsRegistry,
	type MetricsReporterHandle,
	startMetricsReporter,
} from "@shared/metrics/index";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("MetricsReporter (startMetricsReporter)", () => {
	const reporters: MetricsReporterHandle[] = [];
	const make = (send: (frame: string) => boolean, intervalMs = 50) => {
		const registry = new MetricsRegistry();
		const counter = registry.register({
			name: "ctrlirl_test_total",
			help: "T.",
			type: "counter",
		}) as CounterHandle;
		counter.inc(1);
		const sent: string[] = [];
		const reporter = startMetricsReporter(registry, {
			role: "encoder",
			intervalMs,
			now: () => 1_700_000_000_000,
			send: (m) => {
				sent.push(m);
				return send(m);
			},
		});
		reporters.push(reporter);
		return { registry, sent, reporter };
	};
	afterAll(() => {
		for (const r of reporters) r.stop();
	});

	test("flushes immediately on start", () => {
		const { sent } = make(() => true);
		expect(sent.length).toBe(1);
		expect(sent[0]).toContain('"type":"metrics.report"');
	});

	test("pushes repeatedly on the interval", async () => {
		const { sent } = make(() => true);
		const atStart = sent.length;
		await sleep(160);
		expect(sent.length).toBeGreaterThanOrEqual(atStart + 2);
	});

	test("flush() pushes one snapshot on demand", () => {
		const { sent, reporter } = make(() => true);
		const before = sent.length;
		reporter.flush();
		expect(sent.length).toBe(before + 1);
	});

	test("stop() halts the timer (no further sends)", async () => {
		const { sent, reporter } = make(() => true);
		const before = sent.length;
		reporter.stop();
		await sleep(120);
		expect(sent.length).toBe(before);
	});

	test("send() returning false is not fatal", async () => {
		const { reporter, sent } = make(() => false);
		await sleep(120);
		expect(sent.length).toBeGreaterThanOrEqual(2); // kept trying, never threw
	});

	test("snapshot carries role and sample kind", () => {
		const { sent } = make(() => true);
		const frame = JSON.parse(sent[0]!);
		expect(frame.type).toBe("metrics.report");
		expect(frame.data.role).toBe("encoder");
		expect(frame.data.protocol).toBe(1);
		const sample = frame.data.samples[0];
		expect(sample.name).toBe("ctrlirl_test_total");
		expect(sample.type).toBe("counter");
	});
});
