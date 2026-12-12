/**
 * The network module's transfer-rate sampler (relay role): sysfs byte
 * counters → bytes/sec rates, baseline-only first sample, counter-reset
 * clamping and dropped interfaces.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createTrafficSampler,
	machineInterfaces,
	setSysfsNetDirForTest,
} from "../client/modules/network/traffic";

let dir = "";
afterEach(() => {
	setSysfsNetDirForTest(null);
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = "";
});

/** A sysfs fixture counter file (`<iface>/statistics/<n>`). */
function put(
	iface: string,
	name: "rx_bytes" | "tx_bytes",
	value: number,
): void {
	const d = join(dir, iface, "statistics");
	mkdirSync(d, { recursive: true });
	writeFileSync(join(d, name), `${value}\n`);
}

describe("traffic sampler", () => {
	test("first sample is the baseline only; rates appear from the second", () => {
		dir = join(tmpdir(), `traffic-${Date.now()}`);
		mkdirSync(join(dir, "eth0", "statistics"), { recursive: true });
		put("eth0", "rx_bytes", 1_000);
		put("eth0", "tx_bytes", 2_000);
		setSysfsNetDirForTest(dir);

		const frames: {
			iface: string;
			rxBytesPerSec: number;
			txBytesPerSec: number;
		}[][] = [];
		const sampler = createTrafficSampler((rates) => frames.push(rates));
		sampler.setInterfaces(["eth0"]);

		sampler.tickForTest(0);
		expect(frames).toHaveLength(0); // baseline only

		put("eth0", "rx_bytes", 1_000 + 250_000);
		put("eth0", "tx_bytes", 2_000 + 500_000);
		sampler.tickForTest(1_000); // 1 s after the t=0 baseline
		expect(frames).toHaveLength(1);
		const rate = frames[0][0];
		expect(rate.iface).toBe("eth0");
		// Positive delta over a positive interval → positive rates.
		expect(rate.rxBytesPerSec).toBeGreaterThan(0);
		expect(rate.txBytesPerSec).toBeGreaterThan(0);
	});

	test("a counter reset contributes 0, never a negative rate", () => {
		dir = join(tmpdir(), `traffic-reset-${Date.now()}`);
		mkdirSync(join(dir, "wlan0", "statistics"), { recursive: true });
		put("wlan0", "rx_bytes", 9_999_999);
		put("wlan0", "tx_bytes", 0);
		setSysfsNetDirForTest(dir);

		const frames: Parameters<Parameters<typeof createTrafficSampler>[0]>[0][] =
			[];
		const sampler = createTrafficSampler((rates) => frames.push(rates));
		sampler.setInterfaces(["wlan0"]);
		sampler.tickForTest(0);
		put("wlan0", "rx_bytes", 10); // counter went backwards (re-enumeration)
		sampler.tickForTest(1_000);
		expect(frames).toHaveLength(1);
		expect(frames[0][0].rxBytesPerSec).toBe(0);
		expect(frames[0][0].txBytesPerSec).toBeGreaterThanOrEqual(0);
	});

	test("an unreadable interface drops out of the frame", () => {
		dir = join(tmpdir(), `traffic-gone-${Date.now()}`);
		mkdirSync(join(dir, "eth0", "statistics"), { recursive: true });
		put("eth0", "rx_bytes", 0);
		put("eth0", "tx_bytes", 0);
		setSysfsNetDirForTest(dir);

		const frames: Parameters<Parameters<typeof createTrafficSampler>[0]>[0][] =
			[];
		const sampler = createTrafficSampler((rates) => frames.push(rates));
		sampler.setInterfaces(["eth0", "usb0"]);
		sampler.tickForTest(); // baseline (eth0 only — usb0 has no counters)
		rmSync(join(dir, "eth0"), { recursive: true, force: true });
		sampler.tickForTest(); // eth0 unreadable now → no frame at all
		expect(frames).toHaveLength(0);
	});

	test("machineInterfaces excludes CtrLink tunnel TUNs and leg TUNs", () => {
		expect(
			machineInterfaces([
				"eth0",
				"wlan0",
				"rltun0_eth0",
				"rltun12_usb0",
				"rtltun-eth0",
				"lo",
			]),
		).toEqual(["eth0", "wlan0", "lo"]);
	});
});
