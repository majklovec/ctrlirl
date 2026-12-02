import { describe, expect, test } from "bun:test";
import { createModemAutodial } from "../client/modules/modems/autodial";
import type { ModemInfo } from "../client/modules/modems/types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function modem(index: number, state: string): ModemInfo {
	return {
		index,
		path: `/org/freedesktop/ModemManager1/Modem/${index}`,
		state,
		powerState: "on",
	};
}

/**
 * Fake deps whose modems can change state between ticks; every
 * `activateGsmConn` blocks until `finish()` (like a real `nmcli -w 60 conn
 * up` waiting for re-registration), which also proves a long dial never
 * stalls the 1 s drop watch.
 */
function build(initial: Record<number, string>, watchMs = 5) {
	const ensured: number[] = [];
	const activated: string[] = [];
	const resets: number[] = [];
	const activations: Array<() => void> = [];
	const box: { current: Record<number, string> } = {
		current: { ...initial },
	};
	const deps = {
		detectModems: async () =>
			Object.entries(box.current).map(([index, state]) =>
				modem(Number(index), state),
			),
		ensureGsmConn: async (m: ModemInfo) => {
			ensured.push(m.index);
			return `connection-${m.index}`;
		},
		gsmConnActive: async () => false,
		activateGsmConn: async (uuid: string) => {
			activated.push(uuid);
			await new Promise<void>((resolve) => activations.push(resolve));
			return true;
		},
		resetModem: async (index: number) => {
			resets.push(index);
			return true;
		},
		watchMs,
	};
	const autodial = createModemAutodial(deps);
	return {
		autodial,
		ensured,
		activated,
		resets,
		finish: () => activations.shift()?.(),
		setStates: (next: Record<number, string>) => {
			box.current = { ...next };
		},
	};
}

describe("modem auto-dial loop", () => {
	test("dials registered modems on start and skips unavailable states", async () => {
		const { autodial, ensured, activated } = build({
			1: "registered-home",
			2: "searching",
		});
		try {
			autodial.start();
			await sleep(20);
		} finally {
			autodial.stop();
		}
		expect(ensured).toEqual([1]);
		expect(activated).toEqual(["connection-1"]);
	});

	test("re-dials immediately when a registered modem drops", async () => {
		const { autodial, activated, finish, setStates } = build({
			1: "registered-home",
		});
		try {
			autodial.start();
			await sleep(20); // first health pass dials the registered modem
			expect(activated).toHaveLength(1);

			// Drop the modem while the first dial is still pending: the next
			// (≈1 s real / 5 ms here) tick must see the drop and re-dial
			// right away — without the in-flight dial blocking the watch.
			setStates({ 1: "searching" });
			await sleep(20);
			expect(activated).toHaveLength(2);
			finish();
		} finally {
			autodial.stop();
		}
	});

	test("resets a failed modem before re-dialing", async () => {
		const { autodial, activated, resets, finish, setStates } = build({
			1: "registered-home",
		});
		try {
			autodial.start();
			await sleep(20);
			finish();
			setStates({ 1: "failed" });
			await sleep(20);
			expect(resets).toEqual([1]);
			expect(activated).toHaveLength(2);
			finish();
		} finally {
			autodial.stop();
		}
	});

	test("leaves a deliberately disabled modem alone", async () => {
		const { autodial, activated, resets, finish, setStates } = build({
			1: "registered-home",
		});
		try {
			autodial.start();
			await sleep(20);
			finish();
			setStates({ 1: "disabled" });
			await sleep(20);
			expect(resets).toEqual([]);
			expect(activated).toHaveLength(1);
		} finally {
			autodial.stop();
		}
	});
});
