import { describe, expect, test } from "bun:test";
import dhcp, {
	parseLeases,
	renderConfig,
	renderNetplan,
	renderNftables,
} from "../client/modules/dhcp_server/backend";
import type { DhcpServerConfig } from "../client/modules/dhcp_server/types";

const cfg = (): DhcpServerConfig => ({
	enabled: true,
	interface: "br0",
	staticAddress: "192.168.10.1",
	prefixLength: 24,
	rangeStart: "192.168.10.100",
	rangeEnd: "192.168.10.200",
	leaseTime: "12h",
	gateway: "",
	dns: "",
	domain: "",
	netplanFile: "90-ctrlirl-dhcp.yaml",
	wanInterface: "eth0",
	enableNat: true,
});

describe("dhcp_server renderers", () => {
	test("dnsmasq config is DHCP-only and never serves DNS", () => {
		const out = renderConfig(cfg());
		expect(out).toContain("port=0");
		expect(out).toContain("bind-dynamic");
		expect(out).toContain("dhcp-range=192.168.10.100,192.168.10.200,12h");
		expect(out).not.toContain("dhcp-option=6,");
	});

	test("netplan carries the static address, routes and nameservers", () => {
		const c = { ...cfg(), gateway: "192.168.10.254", dns: "1.1.1.1, 8.8.8.8" };
		const out = renderNetplan(c);
		expect(out).toContain("renderer: NetworkManager");
		expect(out).toContain("- 192.168.10.1/24");
		expect(out).toContain("via: 192.168.10.254");
		expect(out).toContain("- 1.1.1.1");
		expect(out).toContain("- 8.8.8.8");
	});

	test("nftables uses the isolated table and the early forward chain", () => {
		const out = renderNftables(cfg());
		expect(out).toContain("table ip ctrlirl_nat");
		expect(out).toContain("type nat hook postrouting priority srcnat;");
		expect(out).toContain("type filter hook forward priority -10;");
		expect(out).toContain("ct state established,related accept");
		// The pre-delete makes re-application idempotent (nft -f aborts on first error).
		expect(out.indexOf("delete table ip ctrlirl_nat")).toBeLessThan(
			out.indexOf("{"),
		);
	});
});

describe("dhcp_server lease parsing", () => {
	test("parses the 5-field format, maps * hostname and sorts IP-numeric", () => {
		const raw = [
			"1893456000 aa:bb:cc:dd:ee:ff 192.168.10.101 phone 01:aa",
			"1893456000 11:22:33:44:55:66 192.168.10.9 * 01:bb",
			"0 11:22:33:44:55:77 192.168.10.2 static-host 01:cc",
			"",
		].join("\n");
		const leases = parseLeases(raw);
		expect(leases.map((l) => l.ip)).toEqual([
			"192.168.10.2",
			"192.168.10.9",
			"192.168.10.101",
		]);
		expect(leases[1].hostname).toBe("");
		expect(leases[0].expiresAt).toBe(0);
		expect(leases[2].clientId).toBe("01:aa");
	});

	test("empty input is an empty list", () => {
		expect(parseLeases("")).toEqual([]);
	});
});

describe("dhcp_server registration", () => {
	test("declares the wired role module, methods and defaults", () => {
		expect(dhcp.id).toBe("dhcp_server");
		expect(dhcp.kind).toBe("device");
		expect(dhcp.methods).toEqual([
			"dhcp.start",
			"dhcp.stop",
			"dhcp.status",
			"dhcp.leases",
			"dhcp.nat.status",
		]);
		expect(dhcp.events).toContain("dhcp.status");
		// Prefilled from the ctrlink_relay install layout.
		expect(dhcp.configDefaults?.interface).toBe("eth1");
		expect(dhcp.configDefaults?.staticAddress).toBe("192.168.10.1");
		expect(dhcp.configDefaults?.rangeStart).toBe("192.168.10.100");
		expect(dhcp.configDefaults?.rangeEnd).toBe("192.168.10.199");
		expect(dhcp.configDefaults?.leaseTime).toBe("12h");
		expect(dhcp.configDefaults?.dns).toBe("1.1.1.1, 8.8.8.8");
		const names = (dhcp.configFields ?? []).map((f) => f.name);
		for (const key of [
			"interface",
			"staticAddress",
			"prefixLength",
			"rangeStart",
			"rangeEnd",
			"leaseTime",
			"gateway",
			"dns",
			"domain",
			"netplanFile",
			"wanInterface",
			"enableNat",
		])
			expect(names).toContain(key);
		// Every field the operator sees starts at its default (gateway/domain
		// stay blank on purpose — the interface IP / no domain).
		const defaults = dhcp.configDefaults as Record<string, unknown> | undefined;
		for (const f of dhcp.configFields ?? []) {
			if (f.name === "gateway" || f.name === "domain") continue;
			expect(f.defaultValue, f.name).toBe(
				defaults?.[f.name] as string | number | boolean | undefined,
			);
		}
	});
});
