/*
 * 1 Hz poller of ctrlirl-coder's SRTLA telemetry (`GET http://<api>/srtla`),
 * mapped onto the per-link `stream.stats` frames the UI shows.
 */
import {
    coderSrtlaStats,
    type SrtlaControlState,
    type SrtlaStatsEvent,
} from "../../../shared/srtla";

const POLL_MS = 1_000;
const FETCH_TIMEOUT_MS = 800;

type StatsListener = (ev: SrtlaStatsEvent) => void;
type ChangeListener = () => void;

export class SrtlaStatsPoller {
    private timer: ReturnType<typeof setInterval> | undefined;
    private url: string | undefined;
    private connected = false;
    private last: SrtlaStatsEvent = { at: 0, stats: null };
    private rttMin = new Map<string, number>();
    private readonly statsListeners = new Set<StatsListener>();
    private readonly changeListeners = new Set<ChangeListener>();

    state(): SrtlaControlState {
        return { supported: !!this.url, connected: this.connected };
    }

    latest(): SrtlaStatsEvent {
        return this.last;
    }

    onStats(listener: StatsListener): () => void {
        this.statsListeners.add(listener);
        return () => this.statsListeners.delete(listener);
    }

    onChange(listener: ChangeListener): () => void {
        this.changeListeners.add(listener);
        return () => this.changeListeners.delete(listener);
    }

    /** Start polling `http://<apiAddr>/srtla`; no-op without an address. */
    start(apiAddr: string | undefined): void {
        this.stop();
        if (!apiAddr) return;
        this.url = `http://${apiAddr}/srtla`;
        this.rttMin = new Map();
        this.timer = setInterval(() => void this.poll(), POLL_MS);
    }

    stop(): void {
        if (this.timer) clearInterval(this.timer);
        this.timer = undefined;
        const wasActive = !!this.url;
        this.url = undefined;
        this.setConnected(false);
        if (wasActive) this.publish(null);
    }

    private async poll(): Promise<void> {
        const url = this.url;
        if (!url) return;
        let raw: unknown;
        try {
            const res = await fetch(url, {
                signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
            });
            raw = res.ok ? await res.json() : undefined;
        } catch {
            raw = undefined;
        }
        if (url !== this.url) return; // stopped or restarted meanwhile
        const stats = coderSrtlaStats(raw, this.rttMin);
        this.setConnected(!!stats);
        this.publish(stats);
    }

    private publish(stats: SrtlaStatsEvent["stats"]): void {
        this.last = { at: Date.now(), stats };
        for (const l of this.statsListeners) l(this.last);
    }

    private setConnected(connected: boolean): void {
        if (connected === this.connected) return;
        this.connected = connected;
        for (const l of this.changeListeners) l();
    }
}
