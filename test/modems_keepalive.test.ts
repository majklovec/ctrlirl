import { describe, expect, spyOn, test } from "bun:test";
import { createSocket } from "node:dgram";
import type { ModuleCore } from "../client/backend/module_core";
import {
	KEEPALIVE_EVENT,
	keepaliveTick,
	startModemKeepalive,
	stopModemKeepalive,
} from "../client/modules/modems/keepalive";
import { sendKeepalive } from "../client/modules/modems/keepalive_udp";
import {
	bindModemManager,
	modemActiveNetworkIface,
} from "../client/modules/modems/modems";
import type { ModemInfo } from "../client/modules/modems/types";
import { getLogSink, setLogSink } from "../shared/log_registry";

const modem = (index: number, state: string): ModemInfo => ({
	index,
	path: "",
	state,
	powerState: "on",
});

describe("UDP modem keepalive", () => {
	test("sends a DNS datagram over a real loopback socket", async () => {
		const server = createSocket("udp4");
		try {
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.bind(0, "127.0.0.1", resolve);
			});
			const received = new Promise<Buffer>((resolve, reject) => {
				const timeout = setTimeout(
					() => reject(new Error("UDP packet not received")),
					2000,
				);
				server.once("message", (packet) => {
					clearTimeout(timeout);
					resolve(packet);
				});
			});
			await sendKeepalive("lo", "127.0.0.1", server.address().port);
			expect([...(await received)]).toEqual([
				0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1,
			]);
		} finally {
			server.close();
		}
	});

	test("does not fall back to another interface when the requested device is absent", async () => {
		await expect(sendKeepalive("missing0", "127.0.0.1", 53)).rejects.toThrow(
			"SO_BINDTODEVICE",
		);
	});

	test("only sends on connected modems and reports failures independently", async () => {
		const warns: string[] = [];
		const prevSink = getLogSink();
		setLogSink((_s, level, msg) => {
			if (level === "warn") warns.push(msg);
		});
		try {
			const sent: string[] = [];
			const emitted: unknown[][] = [];
			await keepaliveTick({
				send: async (iface, target, port) => {
					sent.push(`${iface}:${target}:${port}`);
					if (iface === "wwan2") throw new Error("no route");
				},
				detect: async () => [
					modem(0, "connected"),
					modem(1, "registered"),
					modem(2, "connected"),
					modem(3, "connected"),
				],
				modemIface: async (m) => (m.index === 3 ? null : `wwan${m.index}`),
				emit: (...args) => emitted.push(args),
				target: "1.1.1.1",
				port: 53,
				intervalMs: 50_000,
				now: () => 1000,
			});
			expect(sent.sort()).toEqual(["wwan0:1.1.1.1:53", "wwan2:1.1.1.1:53"]);
			expect(emitted).toEqual([
				[
					KEEPALIVE_EVENT,
					{
						target: "1.1.1.1",
						port: 53,
						intervalMs: 50_000,
						keepalives: [
							{ index: 0, iface: "wwan0", ok: true, at: 1000 },
							{ index: 2, iface: "wwan2", ok: false, at: 1000 },
							{ index: 3, iface: null, ok: false, at: 1000 },
						],
					},
					{ retain: true },
				],
			]);
			expect(warns).toHaveLength(2);
		} finally {
			if (prevSink) setLogSink(prevSink);
		}
	});

	test("does not publish an in-flight result after stop", async () => {
		let finish!: () => void;
		const inFlight = new Promise<void>((resolve) => {
			finish = resolve;
		});
		const emitted: unknown[][] = [];
		startModemKeepalive({
			detect: async () => [modem(0, "connected")],
			modemIface: async () => "wwan0",
			send: async () => inFlight,
			emit: (...args) => emitted.push(args),
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		stopModemKeepalive((...args) => emitted.push(args));
		finish();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(emitted).toEqual([[KEEPALIVE_EVENT, null, { retain: false }]]);
	});
});

describe("dual-stack (IPv6) probe", () => {
	test("probes the IPv6 target on bearers with a global IPv6, and tolerates its failure", async () => {
		const warns: string[] = [];
		const prevSink = getLogSink();
		setLogSink((_s, level, msg) => {
			if (level === "warn") warns.push(msg);
		});
		try {
			const sent: string[] = [];
			const emitted: unknown[][] = [];
			await keepaliveTick({
				send: async (iface, target, port) => {
					sent.push(`${iface}:${target}:${port}`);
					// The carrier drops the v6 flow on wwan1 — must NOT
					// fail the modem's keepalive.
					if (iface === "wwan1" && target.includes(":"))
						throw new Error("no route to host");
				},
				detect: async () => [modem(0, "connected"), modem(1, "connected")],
				modemIface: async (m) => `wwan${m.index}`,
				hasGlobalIpv6: async () => true,
				emit: (...args) => emitted.push(args),
				intervalMs: 15_000,
				now: () => 1000,
			});
			// Both bearers are dual-stack: IPv4 + IPv6 probe each.
			expect(sent).toContain("wwan0:1.1.1.1:53");
			expect(sent).toContain("wwan0:2606:4700:4700::1111:53");
			expect(sent).toContain("wwan1:1.1.1.1:53");
			expect(sent).toContain("wwan1:2606:4700:4700::1111:53");
			expect(sent).toHaveLength(4);
			// The failed IPv6 probe is logged, never surfaced as a modem
			// keepalive failure.
			expect(warns.some((w) => w.includes("IPv6 keepalive"))).toBe(true);
			expect(warns.every((w) => !w.startsWith("keepalive for modem"))).toBe(
				true,
			);
			const [_, payload] = emitted[0] as [string, { keepalives: unknown[] }];
			expect(payload.keepalives).toEqual([
				{ index: 0, iface: "wwan0", ok: true, at: 1000 },
				{ index: 1, iface: "wwan1", ok: true, at: 1000 },
			]);
			expect(payload).toMatchObject({
				target: "1.1.1.1",
				target6: "2606:4700:4700::1111",
				port6: 53,
				intervalMs: 15_000,
			});
		} finally {
			if (prevSink) setLogSink(prevSink);
		}
	});

	test("without the dual-stack gate no IPv6 probe is sent", async () => {
		const sent: string[] = [];
		const emitted: unknown[][] = [];
		await keepaliveTick({
			send: async (iface, target, port) => {
				sent.push(`${iface}:${target}:${port}`);
			},
			detect: async () => [modem(0, "connected")],
			modemIface: async () => "wwan0",
			emit: (...args) => emitted.push(args),
			intervalMs: 15_000,
			now: () => 1000,
		});
		expect(sent).toEqual(["wwan0:1.1.1.1:53"]);
		const [_, payload] = emitted[0] as [string, Record<string, unknown>];
		expect(payload).not.toHaveProperty("target6");
	});
});

test("sends an IPv6 DNS datagram over a real loopback socket", async () => {
	const nodeDgram = await import("node:dgram");
	const server = nodeDgram.createSocket("udp6");
	const received = new Promise<Buffer>((resolve, reject) => {
		const timeout = setTimeout(
			() => reject(new Error("IPv6 UDP packet not received")),
			2000,
		);
		server.once("message", (packet) => {
			clearTimeout(timeout);
			resolve(packet);
		});
	});
	try {
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.bind(0, "::1", resolve);
		});
		await sendKeepalive("lo", "::1", server.address().port);
		expect([...(await received)]).toEqual([
			0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1,
		]);
	} finally {
		server.close();
	}
});

test("resolves only the current modem's connected bearer", async () => {
	const commands: string[] = [];
	const run: ModuleCore["run"] = async (command, args) => {
		commands.push(`${command} ${args.join(" ")}`);
		if (args.join(" ") === "-m 1 --output-keyvalue")
			return [
				"modem.generic.bearers.value[1]: /org/freedesktop/ModemManager1/Bearer/5",
				"modem.generic.bearers.value[2]: /org/freedesktop/ModemManager1/Bearer/6",
			].join("\n");
		if (args.join(" ") === "-b 5") return "connected: no\ninterface: wwan0";
		if (args.join(" ") === "-b 6") return "connected: yes\ninterface: wwan1";
		return "";
	};
	bindModemManager({ run } as ModuleCore);
	expect(await modemActiveNetworkIface(modem(1, "connected"))).toBe("wwan1");
	expect(await modemActiveNetworkIface(modem(2, "connected"))).toBeNull();
	expect(commands.some((command) => command.startsWith("ip "))).toBe(false);
});
