import type { UdpRelay } from "@ctrlirl/udp-relay";

const RATE_SAMPLE_MS = 1_000;

interface RelayRate {
    rxBytesPerSec: number;
    txBytesPerSec: number;
}

type RelaySample = {
    rx: number;
    tx: number;
    at: number;
};

/** Tracks live relay throughput independently from relay lifecycle management. */
export function createRelayRateSampler(
    relays: ReadonlyMap<string, UdpRelay>,
) {
    const lastSample = new Map<string, RelaySample>();
    const liveRates = new Map<string, RelayRate>();
    let timer: ReturnType<typeof setInterval> | undefined;

    function sample(): void {
        const now = Date.now();
        for (const [name, relay] of relays) {
            const stats = relay.stats();
            const previous = lastSample.get(name);
            if (previous) {
                const elapsedSeconds = (now - previous.at) / 1_000;
                if (elapsedSeconds > 0) {
                    liveRates.set(name, {
                        // Counters can reset when a relay restarts mid-sample.
                        rxBytesPerSec: Math.max(
                            0,
                            (stats.encRxBytes - previous.rx) / elapsedSeconds,
                        ),
                        txBytesPerSec: Math.max(
                            0,
                            (stats.encTxBytes - previous.tx) / elapsedSeconds,
                        ),
                    });
                }
            }
            lastSample.set(name, {
                rx: stats.encRxBytes,
                tx: stats.encTxBytes,
                at: now,
            });
        }
        for (const name of lastSample.keys()) {
            if (!relays.has(name)) {
                lastSample.delete(name);
                liveRates.delete(name);
            }
        }
    }

    return {
        start(): void {
            if (timer) return;
            timer = setInterval(sample, RATE_SAMPLE_MS);
            timer.unref?.();
        },
        stop(): void {
            if (timer) clearInterval(timer);
            timer = undefined;
            lastSample.clear();
            liveRates.clear();
        },
        remove(name: string): void {
            lastSample.delete(name);
            liveRates.delete(name);
        },
        get(name: string): RelayRate | undefined {
            return liveRates.get(name);
        },
    };
}
