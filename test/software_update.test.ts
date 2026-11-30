/*
 * software_update module tests: the apt-output parsers, the check back-off
 * cadence (1 h on success, 10 s ×12 then 1 min while failing), the streaming
 * `dist-upgrade` progress accounting + reboot detection, and the update guards
 * (auto off / streaming / already running / failed check). The apt/OS boundary
 * is injected (SoftwareUpdateDelegates), so nothing here shells out.
 */
import { describe, expect, test } from "bun:test";
import {
	parseAptUpgradedPackages,
	parseUpgradePackageCount,
	SoftwareUpdateManager,
} from "../client/modules/software_update/manager";
import type {
	SoftwareUpdateDelegates,
	UpdateProgress,
} from "../client/modules/software_update/types";

// ── apt-output parsers ─────────────────────────────────────────

describe("parseUpgradePackageCount", () => {
	test("reads the 'N upgraded,' summary line", () => {
		expect(
			parseUpgradePackageCount("3 upgraded, 0 to remove, 0 to install."),
		).toBe(3);
	});

	test("falls back to the 'following packages' block", () => {
		const out = [
			"Reading package lists...",
			"The following packages will be upgraded:",
			"  pkg-a pkg-b",
			"",
			"Preparing to unpack ...",
		].join("\n");
		expect(parseUpgradePackageCount(out)).toBe(2);
	});

	test("multiple packages on separate lines", () => {
		const out =
			"The following packages will be upgraded:\n  a\n  b\n  c\n\n";
		expect(parseUpgradePackageCount(out)).toBe(3);
	});

	test("no count → undefined", () => {
		expect(parseUpgradePackageCount("Reading package lists...")).toBeUndefined();
	});

	test("empty string → undefined", () => {
		expect(parseUpgradePackageCount("")).toBeUndefined();
	});
});

describe("parseAptUpgradedPackages", () => {
	test("collects names from Unpacking + Setting up, deduped", () => {
		const out = [
			"Unpacking libc6 (2.39-1) over (2.38-1) ...",
			"Unpacking openssl (3.0.9-1) over (3.0.8) ...",
			"Setting up libc6 (2.39-1) ...",
			"Setting up openssl (3.0.9-1) ...",
			"Setting up libssl3 (3.0.9-1) ...",
		].join("\n");
		expect(parseAptUpgradedPackages(out).sort()).toEqual([
			"libc6",
			"libssl3",
			"openssl",
		]);
	});

	test("empty log → empty set", () => {
		expect(parseAptUpgradedPackages("")).toEqual([]);
	});
});

// ── helpers ────────────────────────────────────────────────────

/** An AsyncIterable over the given text chunks (apt's streamed stdout). */
async function* stream(chunks: string[]): AsyncGenerator<Uint8Array> {
	const enc = new TextEncoder();
	for (const c of chunks) yield enc.encode(c);
}

interface Spy {
	reboots: number;
	exits: number[];
	progress: UpdateProgress[];
	count: number;
}

/** Build a manager with fakes; `overrides` patches the delegates/options. */
function makeManager(
	overrides?: {
		auto?: boolean;
		streaming?: boolean;
		rebootPackageList?: string[];
		aptHeldBackPackages?: string | string[];
		spawnChunks?: string[];
		spawnStderr?: string[];
		upgradeExit?: number;
		aptUpdateOk?: boolean;
		spawnVerb?: { seen: string[] };
	},
) {
	const spy: Spy = { reboots: 0, exits: [], progress: [], count: 7 };
	const spawnVerb = overrides?.spawnVerb;
	const delegates: SoftwareUpdateDelegates = {
		runAptUpdate: async () => ({
			ok: overrides?.aptUpdateOk ?? true,
			code: overrides?.aptUpdateOk ?? true ? 0 : 1,
			stderr: overrides?.aptUpdateOk ?? true ? "" : "boom",
		}),
		spawnUpgrade: async (verb) => {
			spawnVerb?.seen.push(...verb);
			return {
				stdout: stream(overrides?.spawnChunks ?? APT_OK),
				stderr: stream(overrides?.spawnStderr ?? [""]),
				exitCode: Promise.resolve(overrides?.upgradeExit ?? 0),
			};
		},
		countUpgradable: async () => spy.count,
		spawnReboot: () => {
			spy.reboots++;
		},
		exit: (code) => {
			spy.exits.push(code);
		},
	};
	let clock = 1_000_000;
	const manager = new SoftwareUpdateManager({
		auto: overrides?.auto ?? true,
		getMs: () => clock,
		rebootPackageList: overrides?.rebootPackageList ?? [],
		aptHeldBackPackages: overrides?.aptHeldBackPackages,
		delegates,
		isStreaming: () => (overrides?.streaming ?? false),
		onProgress: (p) => spy.progress.push(p),
	});
	return {
		manager,
		spy,
		advance: (ms: number) => {
			clock += ms;
		},
	};
}

/** A successful 3-package dist-upgrade transcript. */
const APT_OK = [
	"Reading package lists...\nBuilding dependency tree...\nThe following 3 packages will be upgraded:\n  libc6 libssl3 openssl\n\n",
	"3 upgraded, 0 to remove, 0 to install.\n",
	"Get:1 http://deb libc6 [1.5 MB]\n",
	"Get:2 http://deb libssl3 [1.2 MB]\n",
	"Get:3 http://deb openssl [1.0 MB]\n",
	"Unpacking libc6 (2.39-1) over (2.38-1) ...\nUnpacking libssl3 (3.0.9-1) over (3.0.8) ...\n",
	"Unpacking openssl (3.0.9-1) over (3.0.8) ...\n",
	"Setting up libc6 (2.39-1) ...\nSetting up libssl3 (3.0.9-1) ...\nSetting up openssl (3.0.9-1) ...\n",
];

// ── check + back-off ───────────────────────────────────────────

describe("check + back-off cadence", () => {
	test("success → 1 h, failures reset, available + lastCheck recorded", async () => {
		const { manager, spy } = makeManager();
		manager.failures = 4;
		const delay = await manager.runCheck();
		expect(delay).toBe(3_600_000);
		expect(manager.failures).toBe(0);
		expect(manager.available).toBe(spy.count);
		expect(manager.lastCheck).toBe(1_000_000);
	});

	test("failure → short retry (10 s) and failures increment", async () => {
		const { manager } = makeManager({ aptUpdateOk: false });
		const delay = await manager.runCheck();
		expect(delay).toBe(10_000);
		expect(manager.failures).toBe(1);
		expect(manager.available).toBe(null);
	});

	test("after 12 consecutive failures → 1 min (not 10 s)", async () => {
		const { manager } = makeManager({ aptUpdateOk: false });
		for (let i = 0; i < 11; i++) await manager.runCheck();
		expect(manager.failures).toBe(11);
		const delay = await manager.runCheck(); // 12th
		expect(manager.failures).toBe(12);
		expect(delay).toBe(60_000);
	});

	test("checkForSoftwareUpdates reports the apt error text", async () => {
		const { manager } = makeManager({ aptUpdateOk: false });
		const err = await manager.checkForSoftwareUpdates();
		expect(err).toContain("apt-get update failed");
		expect(err).toContain("boom");
		expect(manager.checking).toBe(false);
	});
});

// ── streaming upgrade ──────────────────────────────────────────

describe("streaming dist-upgrade", () => {
	test("accounts download / unpack / set-up and exits 0", async () => {
		const { manager, spy } = makeManager({ rebootPackageList: [] });
		await manager.startSoftwareUpdate();
		expect(manager.updating).toBe(false);
		expect(manager.lastResult).toBe(0);
		expect(spy.exits).toEqual([0]);
		expect(spy.reboots).toBe(0);
		// The emitted frames end at full progress (total 3), then a result frame.
		const frames = spy.progress;
		expect(frames.length).toBeGreaterThan(0);
		const mid = frames.find((f) => f.total === 3 && f.downloading === 3);
		expect(mid).toBeDefined();
		expect(frames[frames.length - 1].result).toBe(0);
	});

	test("reboots when a reboot-package is upgraded", async () => {
		const { manager, spy } = makeManager({ rebootPackageList: ["openssl"] });
		await manager.startSoftwareUpdate();
		expect(spy.reboots).toBe(1);
		expect(spy.exits).toEqual([0]);
	});

	test("does not reboot for unrelated packages", async () => {
		const { manager, spy } = makeManager({ rebootPackageList: ["kernel-image"] });
		await manager.startSoftwareUpdate();
		expect(spy.reboots).toBe(0);
		expect(spy.exits).toEqual([0]);
	});

	test("records the stderr as the result on a failed upgrade", async () => {
		const { manager, spy } = makeManager({
			spawnChunks: [],
			spawnStderr: ["E: Sub-process returned an error\n"],
			upgradeExit: 100,
		});
		await manager.startSoftwareUpdate();
		expect(manager.lastResult).toBe("E: Sub-process returned an error\n");
		expect(spy.exits).toEqual([]); // no exit on failure
	});

	test("runs the expected argv (common args + dist-upgrade)", async () => {
		const seen: string[] = [];
		const { manager } = makeManager({ spawnVerb: { seen } });
		await manager.startSoftwareUpdate();
		expect(seen).toEqual([
			"-y",
			"-o",
			"Dpkg::Options::=--force-confdef",
			"-o",
			"Dpkg::Options::=--force-confold",
			"dist-upgrade",
		]);
	});
});

// ── update guards ──────────────────────────────────────────────

describe("startSoftwareUpdate guards", () => {
	test("refused when auto updates are off", async () => {
		const spawnVerb: { seen: string[] } = { seen: [] };
		const { manager, spy } = makeManager({ auto: false, spawnVerb });
		await manager.startSoftwareUpdate();
		expect(spawnVerb.seen).toEqual([]);
		expect(spy.exits).toEqual([]);
		expect(manager.lastResult).toBe(null);
	});

	test("refused while streaming", async () => {
		const spawnVerb: { seen: string[] } = { seen: [] };
		const { manager } = makeManager({ streaming: true, spawnVerb });
		await manager.startSoftwareUpdate();
		expect(spawnVerb.seen).toEqual([]);
	});

	test("refused when a check fails (no upgrade, result recorded)", async () => {
		const spawnVerb: { seen: string[] } = { seen: [] };
		const { manager, spy } = makeManager({ aptUpdateOk: false, spawnVerb });
		await manager.startSoftwareUpdate();
		expect(spawnVerb.seen).toEqual([]);
		expect(manager.lastResult).toBeTypeOf("string");
		// The recorded result is the check's own error (the broadcast frame
		// carries the softer "aborting" wording).
		expect(manager.lastResult).toContain("apt-get update failed");
		expect(spy.exits).toEqual([]);
	});

	test("held-back packages → targeted install verb", async () => {
		const spawnVerb: { seen: string[] } = { seen: [] };
		const { manager } = makeManager({
			spawnVerb,
			aptHeldBackPackages: "linux-image-6.6.65 linux-headers-6.6.65",
		});
		await manager.startSoftwareUpdate();
		expect(spawnVerb.seen).toContain("install");
		expect(spawnVerb.seen).toContain("linux-image-6.6.65");
	});
});
