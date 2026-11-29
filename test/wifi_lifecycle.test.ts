import { describe, expect, test } from "bun:test";
import type { ModuleCore } from "../client/backend/module_core";
import wifi from "../client/modules/wifi/backend";

/** A box with a disconnected wireless device; records every nmcli call. */
function fakeCore(slice: Record<string, unknown>) {
	const calls: string[] = [];
	const core = {
		state: { settings: { modules: { wifi: slice } } },
		run: async (cmd: string, args: string[]) => {
			if (cmd !== "nmcli") return "";
			calls.push(args.join(" "));
			return args.includes("GENERAL.DEVICE,GENERAL.TYPE,GENERAL.STATE")
				? "wlan0:wifi (wireless):disconnected"
				: "";
		},
		logEvent: () => {},
		saveState: async () => {},
	} as unknown as ModuleCore;
	return { core, calls };
}

const start = (core: ModuleCore) =>
	wifi.start({ core } as unknown as Parameters<typeof wifi.start>[0]);
const settle = () => new Promise((r) => setTimeout(r, 10));
const downs = (calls: string[]) =>
	calls.filter((c) => c === "connection down ctrl-irl-wifi");
const ups = (calls: string[]) =>
	calls.filter((c) => c.endsWith("connection up ctrl-irl-wifi"));

// One sequence: the module keeps its running/applied state between steps.
describe("wifi module lifecycle", () => {
	test("connects on start, only toggle-off disconnects, Disconnect re-arms Save", async () => {
		const slice = {
			enabled: false,
			ssid: "home",
			password: "pw",
			band: "auto",
			channel: 0,
		};
		const { core, calls } = fakeCore(slice);
		wifi.bind?.(core);

		// stop() of a module that never started touches nothing.
		await wifi.stop();
		expect(calls).toEqual([]);

		// Enabled at boot with a stored network: start brings it up.
		slice.enabled = true;
		await start(core);
		await settle();
		expect(ups(calls)).toHaveLength(1);

		// An Edit restart (still enabled, same parameters) neither drops
		// nor re-joins the network.
		await wifi.stop();
		await start(core);
		await settle();
		expect(downs(calls)).toHaveLength(0);
		expect(ups(calls)).toHaveLength(1);

		// A manual Disconnect lets the next Save reconnect unchanged parameters.
		await wifi.dispatch?.("wifi.disconnect", {});
		await wifi.stop();
		await start(core);
		await settle();
		expect(ups(calls)).toHaveLength(2);

		// Switched off in the Modules panel: the module's profile goes down.
		slice.enabled = false;
		await wifi.stop();
		expect(downs(calls)).toHaveLength(1);
	});
});
