/**
 * LED module tests: the sysfs controller against a fake /sys on disk, and the
 * backend registration (states, RPC validation, capability, no-sysfs start).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ModuleCore } from "../client/backend/module_core";
import led from "../client/modules/led/backend";
import {
	LedController,
	VALID_TRIGGERS,
} from "../client/modules/led/led_controller";
import type { LedControl } from "../shared/contracts/module_capabilities";
import { ApiError } from "../shared/params";

/** A fake /sys/class/leds with writable trigger files. */
function fakeSysfs(initial = { blue: "none", green: "none" }): string {
	const base = mkdtempSync(join(tmpdir(), "leds-"));
	for (const color of ["blue", "green"] as const) {
		const dir = join(base, `${color}_led`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "trigger"),
			["none", "default-on", "heartbeat"]
				.map((t) => (t === initial[color] ? `[${t}]` : t))
				.join(" "),
		);
	}
	return base;
}

const read = (base: string, color: "blue" | "green") =>
	readFileSync(join(base, `${color}_led`, "trigger"), "utf8");

describe("LedController", () => {
	let base: string;

	beforeEach(() => {
		base = fakeSysfs();
	});
	afterEach(() => rmSync(base, { recursive: true, force: true }));

	test("reads the bracketed active trigger", () => {
		const c = new LedController({ basePath: base });
		expect(c.blue).toBe("none");
		expect(c.green).toBe("none");
	});

	test("writes a valid trigger and re-reads it", () => {
		const c = new LedController({ basePath: base });
		c.blue = "heartbeat";
		c.green = "default-on";
		// The fake file stores the raw written value (the kernel re-renders
		// the bracketed list on a real box; the getter parses both forms).
		expect(read(base, "blue")).toBe("heartbeat");
		expect(read(base, "green")).toBe("default-on");
		expect(c.blue).toBe("heartbeat");
		expect(c.green).toBe("default-on");
	});

	test("rejects an invalid trigger with the valid list", () => {
		const c = new LedController({ basePath: base });
		expect(() => (c.blue = "flash" as never)).toThrow(
			`Invalid trigger: flash. Must be one of: ${VALID_TRIGGERS.join(", ")}`,
		);
	});

	test("names the missing file when the sysfs is absent", () => {
		const c = new LedController({ basePath: join(base, "nope") });
		expect(() => c.blue).toThrow(
			`LED trigger file not found: ${join(base, "nope", "blue_led/trigger")}`,
		);
	});

	test("wraps write failures with the path and a root hint", () => {
		// A directory where the trigger file should be: exists, but unwritable.
		const broken = mkdtempSync(join(tmpdir(), "leds-broken-"));
		mkdirSync(join(broken, "blue_led", "trigger"), { recursive: true });
		const c = new LedController({ basePath: broken });
		expect(() => (c.blue = "none")).toThrow(
			/Failed to write "none".*are you running as root/,
		);
		rmSync(broken, { recursive: true, force: true });
	});
});

/** A fake core bag whose led slice points at `basePath`. */
function fakeCore(basePath: string): ModuleCore {
	return {
		state: { settings: { modules: { led: { enabled: true, basePath } } } },
		logEvent: () => {},
		saveState: async () => {},
		hasCapability: () => false,
		requireCapability: () => {
			throw new Error("not provided in this test");
		},
	} as unknown as ModuleCore;
}

function startCtx(
	basePath: string,
	logs: string[],
): Parameters<typeof led.start>[0] {
	const core = fakeCore(basePath);
	return {
		config: { enabled: true, basePath },
		emit: () => {},
		log: (_section: string, message: string) => logs.push(message),
		core,
	} as unknown as Parameters<typeof led.start>[0];
}

describe("led backend module", () => {
	let base: string;

	beforeEach(() => {
		base = fakeSysfs();
	});
	afterEach(() => rmSync(base, { recursive: true, force: true }));

	test("registration: id, methods, capability, dashboard actions", () => {
		expect(led.id).toBe("led");
		expect(led.methods).toEqual([
			"led.setBlueTrigger",
			"led.setGreenTrigger",
			"led.setState",
			"led.getStatus",
		]);
		const caps = led.services?.capabilities ?? {};
		expect(Object.keys(caps)).toEqual(["led.control"]);
		expect(led.dashboardActions?.length).toBe(4);
	});

	test("start applies systemStarted (blue solid, green off)", async () => {
		const logs: string[] = [];
		led.bind?.(fakeCore(base));
		await led.start(startCtx(base, logs));
		expect(read(base, "blue")).toBe("default-on");
		expect(read(base, "green")).toBe("none");
	});

	test("start without sysfs logs a warning and does not throw", async () => {
		const logs: string[] = [];
		const missing = join(base, "missing");
		led.bind?.(fakeCore(missing));
		await expect(led.start(startCtx(missing, logs))).resolves.toBeUndefined();
		expect(logs.some((l) => l.includes("board LEDs unavailable"))).toBe(true);
	});

	test("setState writes the triggers of the named state", async () => {
		const logs: string[] = [];
		led.bind?.(fakeCore(base));
		await led.start(startCtx(base, logs));

		const res = (await led.dispatch("led.setState", {
			state: "encoderRunning",
		})) as { state: string; blue: string; green: string };
		expect(res).toEqual({
			state: "encoderRunning",
			blue: "heartbeat",
			green: "default-on",
		});
		expect(read(base, "blue")).toBe("heartbeat");
		expect(read(base, "green")).toBe("default-on");

		const idle = (await led.dispatch("led.setState", { state: "idle" })) as {
			state: string;
			blue: string;
			green: string;
		};
		expect(idle).toEqual({ state: "idle", blue: "none", green: "none" });
	});

	test("rejects an unknown state listing the valid ones", async () => {
		led.bind?.(fakeCore(base));
		const err = (await led
			.dispatch("led.setState", { state: "partyMode" })
			.then(() => null)
			.catch((e: unknown) => e)) as ApiError;
		expect(err).toBeInstanceOf(ApiError);
		expect(err.message).toBe(
			"state must be one of systemStarted, encoderRunning, relayRunning, idle",
		);
	});

	test("rejects an unknown trigger listing the valid ones", async () => {
		led.bind?.(fakeCore(base));
		const err = (await led
			.dispatch("led.setBlueTrigger", { trigger: "strobe" })
			.then(() => null)
			.catch((e: unknown) => e)) as ApiError;
		expect(err).toBeInstanceOf(ApiError);
		expect(err.message).toBe(
			"trigger must be one of none, default-on, heartbeat",
		);
	});

	test("setBlueTrigger / setGreenTrigger / getStatus shapes", async () => {
		led.bind?.(fakeCore(base));
		expect(
			await led.dispatch("led.setBlueTrigger", { trigger: "heartbeat" }),
		).toEqual({ blue: "heartbeat", green: "none" });
		expect(
			await led.dispatch("led.setGreenTrigger", { trigger: "default-on" }),
		).toEqual({ blue: "heartbeat", green: "default-on" });
		expect(await led.dispatch("led.getStatus", {})).toEqual({
			blue: "heartbeat",
			green: "default-on",
		});
	});

	test("the led.control capability drives the LEDs", async () => {
		led.bind?.(fakeCore(base));
		await led.start(startCtx(base, []));
		const control = led.services?.capabilities?.["led.control"] as LedControl;
		control.setState("relayRunning");
		expect(control.getStatus()).toEqual({
			blue: "default-on",
			green: "heartbeat",
		});
		control.setBlueTrigger("none");
		expect(control.getStatus()).toEqual({ blue: "none", green: "heartbeat" });
		expect(() => control.setState("nope" as never)).toThrow(
			"state must be one of systemStarted, encoderRunning, relayRunning, idle",
		);
	});

	test("stop turns both LEDs off and swallows sysfs failures", async () => {
		led.bind?.(fakeCore(base));
		await led.start(startCtx(base, []));
		await led.stop();
		expect(read(base, "blue")).toBe("none");
		expect(read(base, "green")).toBe("none");

		// Stop again with no sysfs at all — must not throw.
		led.bind?.(fakeCore(join(base, "missing")));
		await expect(led.stop()).resolves.toBeUndefined();
	});

	test("status reports unknown triggers (never throws)", async () => {
		led.bind?.(fakeCore(join(base, "missing")));
		const st = (await led.status?.()) as {
			led: { blue: string; green: string; available: boolean };
		};
		expect(st.led.blue).toBe("unknown");
		expect(st.led.green).toBe("unknown");
		expect(st.led.available).toBe(false);
	});

	test("checkDependencies reports presence / absence", async () => {
		led.bind?.(fakeCore(base));
		expect(await led.checkDependencies?.()).toEqual({ ok: true });
		led.bind?.(fakeCore(join(base, "missing")));
		expect(await led.checkDependencies?.()).toEqual({
			ok: false,
			messageKey: "led.deps_none",
		});
	});
});
