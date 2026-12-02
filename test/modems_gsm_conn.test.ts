/*
 * `ensureGsmConn` (via the `modems.connect` action): the persistent
 * NetworkManager `type gsm` profile must be dual-stack on BOTH paths — a
 * freshly created connection and a pre-existing one (migrated on sight, so
 * profiles created when IPv6 was still `ignore` pick up the carrier's
 * native IPv6 prefix, the CGNAT bypass).
 */
import { describe, expect, test } from "bun:test";
import type { ModuleCore } from "../client/backend/module_core";
import {
	bindModemManager,
	performModemAction,
} from "../client/modules/modems/modems";

const DEVICE_ID = "/sys/devices/pci0000:00/usb1/1-1/1-1.1/1-1.1:1.0";
const ICCID = "8944741234567890123";

/** A ModuleCore stub that records every command (as "cmd arg …") and serves
 * canned outputs for the mmcli/nmcli shape the module issues. */
function coreStub(outputs: (cmd: string, args: readonly string[]) => string): {
	core: ModuleCore;
	calls: string[];
} {
	const calls: string[] = [];
	const core = {
		run: (
			cmd: string,
			args: readonly string[],
			_throwable?: boolean,
		): Promise<string> => {
			calls.push(`${cmd} ${args.join(" ")}`);
			return Promise.resolve(outputs(cmd, args));
		},
	} as unknown as ModuleCore;
	return { core, calls };
}

function mmStub(args: readonly string[]): string {
	if (args[0] === "-L")
		return "/org/freedesktop/ModemManager1/Modem/0 [Generic] E3372";
	if (args[0] === "-m")
		return [
			"modem.generic.state: registered-home",
			"modem.generic.power-state: on",
			`modem.generic.device-identifier: ${DEVICE_ID}`,
			// `simFields` expects the all-caps `SIM` object name in the path.
			"modem.generic.sim: /org/freedesktop/ModemManager1/SIM/0",
		].join("\n");
	if (args[0] === "-i")
		return [
			`sim.properties.iccid: ${ICCID}`,
			"sim.properties.operator-code: Vodafone CZ",
		].join("\n");
	return "";
}

/**
 * The `gsmConns()` field order: device-id, sim-id, sim-operator-id, apn,
 * username, password, password-flags, home-only, auto-config, network-id.
 */
function gsmFields(apn: string): string {
	return [
		DEVICE_ID,
		ICCID,
		"Vodafone CZ",
		apn,
		"",
		"",
		"",
		"no",
		"no",
		"",
	].join("\n");
}

describe("ensureGsmConn dual-stack profiles", () => {
	test("a NEW gsm connection is created with ipv4/ipv6 auto + eui64", async () => {
		const { core, calls } = coreStub((cmd, args) => {
			if (cmd === "mmcli") return mmStub(args);
			if (cmd === "nmcli") {
				if (args.includes("-f") && args.includes("uuid,type,state")) return ""; // no gsm connections at all yet
				if (args[0] === "connection" && args[1] === "add")
					return "Connection 'mobile-broadband 1' (12345678-1234-1234-1234-123456789abc) successfully added.";
				if (args.includes("conn") && args.includes("up"))
					return "Connection 'mobile-broadband 1' (12345678-1234-1234-1234-123456789abc) successfully activated.";
			}
			return "";
		});
		bindModemManager(core);

		expect(await performModemAction("connect", 0)).toBe(true);

		const add = calls.find((call) => call.startsWith("nmcli connection add"));
		expect(add).toBeDefined();
		// Dual-stack: IPv6 must NOT be ignored (the old CGNAT-trapped default).
		expect(add).toContain("ipv4.method auto");
		expect(add).toContain("ipv6.method auto");
		expect(add).toContain("ipv6.addr-gen-mode eui64");
		expect(add).not.toContain("ipv6.method ignore");
		expect(add).toContain("gsm.apn internet");
		expect(add).toContain("autoconnect yes");
		// And the connection was brought up.
		expect(
			calls.some(
				(call) =>
					call === "nmcli -w 60 conn up 12345678-1234-1234-1234-123456789abc",
			),
		).toBe(true);
	});

	test("an EXISTING ipv6=ignore profile is migrated to dual-stack on sight", async () => {
		const { core, calls } = coreStub((cmd, args) => {
			if (cmd === "mmcli") return mmStub(args);
			if (cmd === "nmcli") {
				if (args.includes("-f") && args.includes("uuid,type,state"))
					return "old-uuid-1:gsm:activated";
				if (args.includes("--get-values")) return gsmFields("");
				if (args.includes("-f") && args.includes("uuid,active"))
					return "old-uuid-1:yes";
				if (args.includes("conn") && args.includes("up"))
					return "Connection 'old-1' (old-uuid-1) successfully activated.";
			}
			return "";
		});
		bindModemManager(core);

		expect(await performModemAction("connect", 0)).toBe(true);

		// The profile is migrated in place — no new connection is created.
		expect(calls.some((call) => call.startsWith("nmcli connection add"))).toBe(
			false,
		);
		const modify = calls.find((call) =>
			call.startsWith("nmcli con modify old-uuid-1"),
		);
		expect(modify).toBeDefined();
		expect(modify).toContain("ipv4.method auto");
		expect(modify).toContain("ipv6.method auto");
		expect(modify).toContain("ipv6.addr-gen-mode eui64");
		// No APN on the old profile → a default one is pushed.
		expect(
			calls.some(
				(call) =>
					call.startsWith("nmcli con modify old-uuid-1") &&
					call.includes("gsm.apn internet"),
			),
		).toBe(true);
	});

	test("an existing profile WITH an APN gets no APN override during migration", async () => {
		const { core, calls } = coreStub((cmd, args) => {
			if (cmd === "mmcli") return mmStub(args);
			if (cmd === "nmcli") {
				if (args.includes("-f") && args.includes("uuid,type,state"))
					return "old-uuid-2:gsm:activated";
				if (args.includes("--get-values"))
					return gsmFields("internet.mnc030.mcc230.gprs");
				if (args.includes("-f") && args.includes("uuid,active"))
					return "old-uuid-2:yes";
				if (args.includes("conn") && args.includes("up"))
					return "Connection 'old-2' (old-uuid-2) successfully activated.";
			}
			return "";
		});
		bindModemManager(core);

		expect(await performModemAction("connect", 0)).toBe(true);

		const modify = calls.find((call) =>
			call.startsWith("nmcli con modify old-uuid-2"),
		);
		expect(modify).toBeDefined();
		expect(modify).toContain("ipv6.method auto");
		expect(modify).not.toContain("gsm.apn");
	});
});
