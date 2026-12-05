import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModuleCore } from "../client/backend/module_core";
import networkModule from "../client/modules/network/backend";
import {
	onReconcile,
	runReconcileForTest,
	setMonitorStuckMsForTest,
} from "../client/modules/network/routing";
import srtlaModule from "../client/modules/srtla/backend";
import {
	addProgrammaticUplink,
	onUplinksChanged,
	reconfigure,
	removeProgrammaticUplink,
	runUplinksResyncOnceForTest,
	setUplinksFileForTest,
	setUplinksResyncIntervalForTest,
} from "../client/modules/srtla/routing";
import { provideCapability, requireCapability } from "../shared/capabilities";
import { setIpQueryForTest } from "../shared/ip";

/**
 * Regression: the SRTLA uplinks file must track the live bond — including
 * CtrLink TUNs that appear after boot and programmatic uplinks — and must
 * self-heal when the last sync ran during a transient down window (the
 * event paths alone can miss that: a wedged reconcile pass and a file
 * written while only one interface was up stay stale until something
 * re-derives the file).
 */

/** A worker-unique fixture: the parallel `srtla_routing` file drives the
 * real `/tmp/srtla_ips.txt`, so this file must never share it. */
const FILE = join(tmpdir(), `srtla_ips_sync_test_${process.pid}.txt`);
setUplinksFileForTest(FILE);

afterAll(() => {
	// No `clearCapabilities()`: the next file in a sequential run provides
	// its own bindings, and wiping the shared registry here would break its
	// top-level `bindModules` (each `bindReal` re-provides what it needs).
	setIpQueryForTest(null);
	setUplinksResyncIntervalForTest(0);
	setUplinksFileForTest(null);
	rmSync(FILE, { force: true });
});

/** Control `ip` output: `addr show up` + `rule`/`route` (the fake runs no `ip` at all). The interface list is read on every call — swap `ref.current` to change the live interfaces. */
function fakeIp(ref: { current: Array<[string, string]> | null }) {
	return async (args: string[]) => {
		if (args.includes("addr") && args.includes("up"))
			return (ref.current ?? [])
				.map(([n, ip]) => `2: ${n}\tinet ${ip}/24 brd x scope host ${n}`)
				.join("\n");
		if (args[0] === "rule")
			return "0:\tfrom all lookup local\n32766:\tfrom all lookup main\n32767:\tfrom all lookup default";
		return "";
	};
}

/** The live interface set; the fake `ip` reads this on every call. */
const ifacesRef: { current: Array<[string, string]> | null } = {
	current: [],
};
let handlerRuns = 0;
let unsubscribeHandler = () => {};

/** The shared device state (so a test can flip bond exclusions). */
let data: Record<string, unknown>;
const bindReal = async (): Promise<void> => {
	data = { network: { selection: { excluded: [] } } };
	const coreStub = {
		config: { DRY_RUN: false },
		state: { data },
		saveState: async () => {},
		notifyStateChange: () => {},
		requireCapability,
		run: async () => "",
		writeFileAtomic: async (path: string, content: string) =>
			writeFileSync(path, content),
		logEvent: () => {},
	} as unknown as ModuleCore;

	// The real capability bag, the way the device wires the modules.
	provideCapability("modems.source", {
		detect: async () => [],
		modemIface: async () => null,
	});
	provideCapability(
		"network.interfaces",
		networkModule.services.capabilities["network.interfaces"],
	);
	networkModule.bind(coreStub);
	srtlaModule.bind(coreStub);
	await srtlaModule.start({ core: coreStub } as never);
};

const onDisk = () => readFileSync(FILE, "utf8").trim().split("\n");
const settle = (ms: number): Promise<void> => Bun.sleep(ms);

beforeEach(() => {
	ifacesRef.current = [
		["eth0", "192.168.10.170"],
		["wlan0", "192.168.50.1"],
		["rltun0_eth0", "10.188.1.2"],
		["rltun0_wwan0", "10.188.3.2"],
	];
	handlerRuns = 0;
	unsubscribeHandler = onUplinksChanged(async () => {
		handlerRuns++;
	});
	setIpQueryForTest(fakeIp(ifacesRef));
});

afterEach(async () => {
	unsubscribeHandler();
	for (const id of ["ctrlink:tun:rltun0_eth0", "ctrlink:tun:rltun0_wwan0"])
		await removeProgrammaticUplink(id);
	srtlaModule.stop?.();
	setMonitorStuckMsForTest(30_000);
});

describe("uplinks file self-heals (periodic resync)", () => {
	test("a stale file converges to the live bond + TUN uplinks", async () => {
		// No timer: heal one explicit tick so the test is deterministic.
		setUplinksResyncIntervalForTest(0);
		await bindReal(); // all four interfaces up, file has all four

		// The streamer registers each live TUN as a programmatic uplink —
		// before the transient down, so no later sync is triggered by it.
		// (Their file writes queue on the uplinks lock, and each write
		// re-derives the file from the *live* selection — settle them before
		// the transient reconfigure so they cannot land after it.)
		await addProgrammaticUplink("ctrlink:tun:rltun0_eth0", "10.188.1.2");
		await addProgrammaticUplink("ctrlink:tun:rltun0_wwan0", "10.188.3.2");
		await settle(30);
		// Transient down: everything except eth0 is out of the bond — that
		// reconcile writes an eth0-only file (the streamer keeps the TUN
		// registrations, so `unselectedIps` is what filters them out).
		data.network.selection.excluded = ["wlan0", "rltun0_eth0", "rltun0_wwan0"];
		await reconfigure();
		expect(onDisk()).toEqual(["192.168.10.170"]);

		// The bond is restored — with no further explicit reconcile, the
		// periodic resync is all that heals the file.
		data.network.selection.excluded = [];
		// Still stale.
		expect(onDisk()).toEqual(["192.168.10.170"]);

		handlerRuns = 0;
		await runUplinksResyncOnceForTest();
		expect(onDisk().sort()).toEqual([
			"10.188.1.2",
			"10.188.3.2",
			"192.168.10.170",
			"192.168.50.1",
		]);
		// The heal reloads the SRTLA leg owners.
		expect(handlerRuns).toBe(1);
	});

	test("an unchanged resync does not reload the consumers", async () => {
		setUplinksResyncIntervalForTest(10);
		await bindReal();
		await reconfigure();
		handlerRuns = 0;
		await settle(120);
		expect(onDisk().sort()).toEqual([
			"10.188.1.2",
			"10.188.3.2",
			"192.168.10.170",
			"192.168.50.1",
		]);
		expect(handlerRuns).toBe(0);
	});

	test("a wedged reconcile pass does not block later interface events", async () => {
		setUplinksResyncIntervalForTest(0);
		await bindReal();

		// A handler that never settles wedges the first monitor pass.
		let release: (() => void) | null = null;
		const wedgedPromise = new Promise<void>((resolve) => {
			release = resolve;
		});
		const wedged = onReconcile(() => wedgedPromise);
		setMonitorStuckMsForTest(20);

		void runReconcileForTest("first event");
		await settle(60); // past the stuck threshold of the pass timeout

		// The next event must override the wedged pass instead of queueing
		// behind it forever.
		let freshRan = false;
		const fresh = onReconcile(async () => {
			freshRan = true;
			return { ok: true, changed: true };
		});
		await runReconcileForTest("second event");
		expect(freshRan).toBe(true);

		fresh();
		release();
		wedged();
	});
});
