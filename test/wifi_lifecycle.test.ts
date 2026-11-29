import { describe, expect, test } from "bun:test";
import type { ModuleCore } from "../client/backend/module_core";
import wifi from "../client/modules/wifi/backend";

const WLAN = "eno2:ethernet:connected\nwlan0:wifi:disconnected";

/** A box whose `nmcli -t -f DEVICE,TYPE,STATE device status` prints
 * `devices` (null = nmcli not installed); records every nmcli call. Like
 * real nmcli, any other `device status` field list is rejected (the
 * error-swallowing wrapper then sees empty output). */
function fakeCore(
	slice: Record<string, unknown>,
	devices: string | null = WLAN,
) {
	const calls: string[] = [];
	const core = {
		state: { settings: { modules: { wifi: slice } } },
		run: async (cmd: string, args: string[]) => {
			if (cmd === "which") return devices === null ? "" : "/usr/bin/nmcli";
			if (cmd !== "nmcli") return "";
			calls.push(args.join(" "));
			return args.join(" ") === "-t -f DEVICE,TYPE,STATE device status"
				? (devices ?? "")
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

describe("wifi dependency check", () => {
	const check = async (devices: string | null) => {
		wifi.bind?.(fakeCore({}, devices).core);
		return wifi.checkDependencies?.();
	};

	test("passes with nmcli and a wireless device", async () => {
		expect(await check(WLAN)).toEqual({ ok: true });
	});

	test("fails without nmcli", async () => {
		expect(await check(null)).toEqual({
			ok: false,
			messageKey: "wifi.no_nmcli",
		});
	});

	test("fails when nmcli has no wireless device (wired-only box)", async () => {
		const wired = "eno2:ethernet:connected\nwg0:wireguard:connected";
		expect(await check(wired)).toEqual({
			ok: false,
			messageKey: "wifi.no_device",
		});
		// Wi-Fi Direct is not a client interface.
		expect(await check("p2p-dev-wlan0:wifi-p2p:disconnected")).toEqual({
			ok: false,
			messageKey: "wifi.no_device",
		});
	});

	test("fails when the wireless device is unavailable", async () => {
		expect(await check("wlan0:wifi:unavailable")).toEqual({
			ok: false,
			messageKey: "wifi.no_device",
		});
	});

	test("agrees with the status the Edit dialog shows", async () => {
		wifi.bind?.(fakeCore({}, "eno2:ethernet:connected").core);
		const status = (await wifi.dispatch?.("wifi.status", {})) as {
			available: boolean;
		};
		expect(status.available).toBe(false);
		wifi.bind?.(fakeCore({}).core);
		const ok = (await wifi.dispatch?.("wifi.status", {})) as {
			available: boolean;
		};
		expect(ok.available).toBe(true);
	});
});
