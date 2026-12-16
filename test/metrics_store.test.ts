import { describe, expect, test } from "bun:test";
import {
	createDeviceMetricsStore,
	type DeviceMetricsStore,
	MetricsReportError,
} from "../server/pages/devices/backend/metrics_store";
import {
	type GaugeHandle,
	MetricsRegistry,
	metricsReportFrame,
} from "@shared/metrics/index";

/** A parsed `metrics.report` frame (the registry pre-parses JSON). */
function frame(role: string, extraSamples = 0): unknown {
	const reg = new MetricsRegistry();
	(
		reg.register({
			name: "ctrlirl_test_total",
			help: "T.",
			type: "counter",
		}) as { inc: (n: number) => void }
	).inc(7);
	for (let i = 0; i < extraSamples; i++)
		(
			reg.register({
				name: `ctrlirl_test_g${i}`,
				help: `G${i}.`,
				type: "gauge",
			}) as GaugeHandle
		).set(i);
	return JSON.parse(
		metricsReportFrame({
			protocol: 1,
			timestamp: 1_700_000_000_000,
			uptimeSeconds: 10,
			role,
			samples: reg.serialize(),
		}),
	);
}

const make = (
	opts: Parameters<typeof createDeviceMetricsStore>[0] = {},
): DeviceMetricsStore =>
	createDeviceMetricsStore({ now: () => 1_700_000_000_000, ...opts });

describe("DeviceMetricsStore", () => {
	test("accepts a report and renders it with server-stamped identity", () => {
		const store = make();
		store.onReport(frame("encoder"), "dev-1", "proj-a");
		const out = store.render("proj-a");
		expect(out).toContain(
			'ctrlirl_test_total{device_id="dev-1",role="encoder"} 7',
		);
	});

	test("server identity overrides labels the device sent", () => {
		const reg = new MetricsRegistry();
		const g = reg.register({
			name: "ctrlirl_test_spoof",
			help: "S.",
			type: "gauge",
			labelNames: ["device_id", "role"],
		}) as GaugeHandle;
		g.set(1, { device_id: "EVIL", role: "relay" });
		const store = make();
		store.onReport(
			JSON.parse(
				metricsReportFrame({
					protocol: 1,
					timestamp: 1,
					uptimeSeconds: 1,
					role: "encoder",
					samples: reg.serialize(),
				}),
			),
			"dev-1",
			"proj-a",
		);
		expect(store.render("proj-a")).toContain(
			'ctrlirl_test_spoof{device_id="dev-1",role="encoder"} 1',
		);
		expect(store.render("proj-a")).not.toContain("EVIL");
	});

	test("rejects a malformed frame with reason protocol", () => {
		const store = make();
		try {
			store.onReport("not json", "dev-1", "proj-a");
			expect.unreachable("should have thrown");
		} catch (e) {
			expect(e).toBeInstanceOf(MetricsReportError);
			expect((e as MetricsReportError).reason).toBe("protocol");
		}
	});

	test("rejects an oversized report with reason samples", () => {
		const store = make({ maxSamplesPerReport: 3 });
		try {
			store.onReport(frame("encoder", 10), "dev-1", "proj-a");
			expect.unreachable("should have thrown");
		} catch (e) {
			expect((e as MetricsReportError).reason).toBe("samples");
		}
	});

	test("rejects a new device once the store is full", () => {
		const store = make({ maxDevices: 1 });
		store.onReport(frame("encoder"), "dev-1", "proj-a");
		try {
			store.onReport(frame("encoder"), "dev-2", "proj-a");
			expect.unreachable("should have thrown");
		} catch (e) {
			expect((e as MetricsReportError).reason).toBe("devices");
		}
		// An already-known device may update itself even when full.
		store.onReport(frame("encoder"), "dev-1", "proj-a");
	});

	test("entries go stale after the TTL and render empty", () => {
		let t = 1_700_000_000_000;
		const store = make({ staleAfterMs: 60_000, now: () => t });
		store.onReport(frame("encoder"), "dev-1", "proj-a");
		t += 61_000;
		expect(store.render("proj-a")).toBe("");
		expect(store.fresh("proj-a").size).toBe(0);
	});

	test("projects are scoped: one token never renders another's devices", () => {
		const store = make();
		store.onReport(frame("encoder"), "dev-1", "proj-a");
		store.onReport(frame("relay"), "dev-2", "proj-b");
		expect(store.render("proj-a")).toContain('device_id="dev-1"');
		expect(store.render("proj-a")).not.toContain("dev-2");
		expect(store.render("proj-b")).toContain('device_id="dev-2"');
		expect(store.render("proj-none")).toBe("");
	});

	test("sweep() drops only stale entries", () => {
		let t = 1_700_000_000_000;
		const store = make({ staleAfterMs: 60_000, now: () => t });
		store.onReport(frame("encoder"), "dev-1", "proj-a");
		t += 61_000;
		store.onReport(frame("encoder"), "dev-2", "proj-a");
		expect(store.sweep()).toBe(1);
		expect(store.fresh("proj-a").has("dev-2")).toBeTrue();
	});
});
