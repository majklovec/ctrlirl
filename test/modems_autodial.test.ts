import { describe, expect, test } from "bun:test";
import { createModemAutodial } from "../client/modules/modems/autodial";
import type { ModemInfo } from "../client/modules/modems/types";

describe("modem auto-dial loop", () => {
    test("dials registered modems once on start and skips unavailable states", async () => {
        const registered: ModemInfo = {
            index: 1,
            path: "/org/freedesktop/ModemManager1/Modem/1",
            state: "registered-home",
            powerState: "on",
        };
        const searching: ModemInfo = {
            ...registered,
            index: 2,
            path: "/org/freedesktop/ModemManager1/Modem/2",
            state: "searching",
        };
        const ensured: number[] = [];
        const activated: string[] = [];
        let finishActivation!: () => void;
        const activationFinished = new Promise<void>((resolve) => {
            finishActivation = resolve;
        });
        const autodial = createModemAutodial({
            detectModems: async () => [registered, searching],
            ensureGsmConn: async (modem) => {
                ensured.push(modem.index);
                return `connection-${modem.index}`;
            },
            gsmConnActive: async () => false,
            activateGsmConn: async (uuid) => {
                activated.push(uuid);
                finishActivation();
                return true;
            },
        });

        try {
            autodial.start();
            autodial.start();
            await activationFinished;
        } finally {
            autodial.stop();
        }

        expect(ensured).toEqual([1]);
        expect(activated).toEqual(["connection-1"]);
    });
});
