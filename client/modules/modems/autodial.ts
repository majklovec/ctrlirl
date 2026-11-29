import { errorMessage } from "../../../shared/util";
import type { ModemInfo } from "./types";

const AUTO_DIAL_MS = 5_000;

interface AutodialDependencies {
    detectModems: () => Promise<ModemInfo[]>;
    ensureGsmConn: (modem: ModemInfo) => Promise<string | null>;
    gsmConnActive: (uuid: string) => Promise<boolean>;
    activateGsmConn: (uuid: string) => Promise<boolean>;
}

/** Owns the periodic auto-reconnect loop, independent of modem operations. */
export function createModemAutodial(deps: AutodialDependencies) {
    let timer: ReturnType<typeof setInterval> | null = null;
    let busy = false;

    function dialReady(state: string): boolean {
        return (
            state.startsWith("registered") ||
            state === "connecting" ||
            state === "connected"
        );
    }

    async function tick(): Promise<void> {
        if (busy) return;
        busy = true;
        try {
            for (const modem of await deps.detectModems()) {
                if (!dialReady(modem.state)) continue;
                const uuid = await deps.ensureGsmConn(modem);
                if (!uuid || (await deps.gsmConnActive(uuid))) continue;
                console.log(
                    `[modems] bringing up gsm connection ${uuid} for modem ${modem.index}`,
                );
                await deps.activateGsmConn(uuid);
            }
        } finally {
            busy = false;
        }
    }

    function runTick(): void {
        void tick().catch((err: unknown) =>
            console.warn("[modems] autodial error:", errorMessage(err)),
        );
    }

    return {
        start(): void {
            if (timer) return;
            console.log(`[modems] auto-dial loop started (every ${AUTO_DIAL_MS}ms)`);
            runTick();
            timer = setInterval(runTick, AUTO_DIAL_MS);
        },
        stop(): void {
            if (!timer) return;
            clearInterval(timer);
            timer = null;
        },
    };
}
