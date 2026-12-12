/*
 * Per-interface transfer-rate sampler (relay role): a 1 Hz sample of each
 * machine interface's sysfs byte counters (`rx_bytes` / `tx_bytes`) turned
 * into bytes/sec rates and pushed downstream — the same design the
 * ctrlink_relay card uses for its live throughput (`rate_sampler.ts`), but
 * on *every* interface of a relay box and sourced from the sysfs counters
 * rather than the relay's forwarded-frame counters.
 *
 * The first sample only records the baseline; rates exist from the second
 * sample on. An interface whose counter went BACKWARDS (counter reset, e.g.
 * a USB radio re-plug) contributes 0 for that interval instead of a negative
 * rate; interfaces that disappear from the machine drop out of the frame.
 */
import { readFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { isCtrlinkTun } from "../../../shared/ctrlink_discovery";

/** Sampling period — one rate sample per second (the card's trend window). */
export const TRAFFIC_SAMPLE_MS = 1_000;

/** Per-interface throughput of one sample. */
export interface IfaceRate {
	iface: string;
	/** Received bytes per second over the interface. */
	rxBytesPerSec: number;
	/** Transmitted bytes per second over the interface. */
	txBytesPerSec: number;
}

interface Counter {
	rx: number;
	tx: number;
	at: number;
}

/** Root of the per-interface sysfs dir (shared with routing.ts's seam). */
let sysfsNetDir = "/sys/class/net";

/** Test seam: point the counter reads at a fixture directory (null restores the default). */
export function setSysfsNetDirForTest(dir: string | null): void {
	sysfsNetDir = dir ?? "/sys/class/net";
}

const readCounter = (iface: string, file: "rx_bytes" | "tx_bytes"): number => {
	try {
		return parseInt(
			readFileSync(join(sysfsNetDir, iface, "statistics", file), "utf8").trim(),
			10,
		);
	} catch {
		return Number.NaN;
	}
};

/** The machine's present physical interfaces for sampling: CtrLink tunnels
 * (`rltun…`) and the relay-side leg TUNs (`rtltun…`) are excluded — both are
 * synthetic; the tunnels' traffic shows on their parent uplink's counters. */
export function machineInterfaces(
	names: string[] = Object.keys(networkInterfaces() ?? {}),
): string[] {
	return names.filter(
		(name) => !isCtrlinkTun(name) && !name.startsWith("rtltun"),
	);
}

/**
 * A 1 Hz transfer-rate sampler. `onSample` fires once per interval with the
 * rates of every interface that had two readable counter samples; the first
 * interval after `start` only records the baseline counters.
 */
export function createTrafficSampler(onSample: (rates: IfaceRate[]) => void) {
	/** Interfaces the backend asked to sample (the machine's IPv4 ifaces). */
	let wanted: string[] = [];
	let last = new Map<string, Counter>();
	let timer: ReturnType<typeof setInterval> | undefined;

	function sample(now = Date.now()): void {
		const next = new Map<string, Counter>();
		const rates: IfaceRate[] = [];
		for (const iface of wanted) {
			const rx = readCounter(iface, "rx_bytes");
			const tx = readCounter(iface, "tx_bytes");
			if (Number.isNaN(rx) || Number.isNaN(tx)) continue;
			next.set(iface, { rx, tx, at: now });
			const prev = last.get(iface);
			if (!prev) continue; // baseline only — no rate on the first sample
			const dt = (now - prev.at) / 1_000;
			if (dt <= 0) continue;
			rates.push({
				iface,
				// Counters can reset when the device re-enumerates mid-sample.
				rxBytesPerSec: Math.max(0, (rx - prev.rx) / dt),
				txBytesPerSec: Math.max(0, (tx - prev.tx) / dt),
			});
		}
		// Dropped interfaces fall out of `next` — their state is gone too.
		last = next;
		if (rates.length) onSample(rates);
	}

	return {
		/** Point the sampler at the interfaces to sample (re-called on
		 * interface changes; new interfaces get their baseline on the next tick). */
		setInterfaces(names: readonly string[]): void {
			wanted = [...names];
		},
		start(): void {
			if (timer) return;
			timer = setInterval(sample, TRAFFIC_SAMPLE_MS);
		},
		stop(): void {
			if (timer) clearInterval(timer);
			timer = undefined;
			last = new Map();
		},
		/** Test seam: run one sampling pass on demand (no timer wait); the
		 * optional timestamp drives the elapsed time deterministically. */
		tickForTest: sample,
	};
}
