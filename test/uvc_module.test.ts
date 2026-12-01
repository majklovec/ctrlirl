/**
 * UVC module tests: the backend registration and RPC/capability surface
 * against a fake `UVCControl` class injected through the `setLoader` seam
 * (no real USB bus needed).
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import uvc, { setLoader } from "../client/modules/uvc/backend";
import type { UvcControlClass } from "../client/modules/uvc/types";
import type { UvcDevices } from "../shared/contracts/module_capabilities";
import { ApiError } from "../shared/params";

// ---------------------------------------------------------------------------
// Fake UVCControl library
// ---------------------------------------------------------------------------

/** A fake camera: one address, a name, and the controls it advertises. */
interface FakeCam {
	address: number;
	vid: number;
	pid: number;
	name: string;
	controls: string[];
}

const CAMS: FakeCam[] = [
	{
		address: 2,
		vid: 0x1234,
		pid: 0xabcd,
		name: "Fake Cam",
		controls: ["brightness", "auto_exposure_mode"],
	},
	{
		address: 3,
		vid: 0x5678,
		pid: 0xef01,
		name: "USB Camera",
		controls: ["brightness"],
	},
];

/**
 * Build a fake `UVCControl` class. `store` holds the written control values
 * (keyed `${address}:${control}:${field}`); `discoverRejects` makes `discover`
 * fail (models a missing/unreadable bus).
 */
type FakeControlSpec = {
	name: string;
	description: string;
	type: string;
	wLength: number;
	fields: Array<{
		name: string;
		offset: number;
		size: number;
		type: string;
		options?: Record<string, number>;
	}>;
};

function makeFakeUVC(
	store: Map<string, number>,
	discoverRejects = false,
): UvcControlClass {
	const controls: Record<string, FakeControlSpec> = {
		brightness: {
			name: "brightness",
			description: "brightness",
			type: "CT",
			wLength: 2,
			fields: [{ name: "wBrightness", offset: 0, size: 2, type: "NUMBER" }],
		},
		auto_exposure_mode: {
			name: "auto_exposure_mode",
			description: "autoexposure",
			type: "CT",
			wLength: 1,
			fields: [
				{
					name: "bAutoExposureMode",
					offset: 0,
					size: 1,
					type: "BITMAP",
					options: { MANUAL: 1, AUTO: 2 },
				},
			],
		},
	};
	const fieldOf = (control: string) => controls[control]?.fields[0];
	const keyFor = (address: number, control: string) =>
		`${address}:${control}:${fieldOf(control)?.name ?? ""}`;

	class FakeUVC {
		static controls = controls;
		static discover = async (): Promise<FakeUVC[]> => {
			if (discoverRejects) throw new Error("io: cannot enumerate devices");
			return CAMS.map((c) => new FakeUVC({ deviceAddress: c.address }));
		};

		deviceAddress: number;
		name: string;
		supportedControls: string[];
		deviceDescriptor: { idVendor: number; idProduct: number };

		constructor(o: { deviceAddress?: number }) {
			const cam = CAMS.find((c) => c.address === o.deviceAddress);
			if (!cam)
				throw new Error(`No device found at address ${o.deviceAddress}`);
			this.deviceAddress = cam.address;
			this.name = cam.name;
			this.supportedControls = [...cam.controls];
			this.deviceDescriptor = { idVendor: cam.vid, idProduct: cam.pid };
		}

		close(): void {}
		async get(control: string): Promise<Record<string, number>> {
			const f = fieldOf(control);
			if (!f) throw new Error(`No control named ${control}`);
			return { [f.name]: store.get(keyFor(this.deviceAddress, control)) ?? 0 };
		}
		async range(control: string): Promise<{ min: number; max: number }> {
			if (!fieldOf(control)) throw new Error(`No control named ${control}`);
			return { min: 0, max: 10 };
		}
		async set(control: string, ...values: number[]): Promise<number[]> {
			const f = fieldOf(control);
			if (!f) throw new Error(`No control named ${control}`);
			for (const v of values) store.set(keyFor(this.deviceAddress, control), v);
			return values;
		}
	}
	return FakeUVC as unknown as UvcControlClass;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function startCtx(emit: (event: string, data: unknown) => void) {
	return {
		config: { enabled: true },
		emit,
		log: () => {},
		core: {} as never,
	} as unknown as Parameters<typeof uvc.start>[0];
}

async function capture(
	method: string,
	params: Record<string, unknown>,
): Promise<{ ok: unknown; err?: ApiError }> {
	try {
		return { ok: await uvc.dispatch(method, params) };
	} catch (e) {
		return { ok: undefined, err: e as ApiError };
	}
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("uvc backend module", () => {
	let store: Map<string, number>;
	const events: { event: string; data: unknown }[] = [];
	const emit = (event: string, data: unknown) => events.push({ event, data });

	beforeEach(async () => {
		store = new Map();
		events.length = 0;
		setLoader(makeFakeUVC(store));
		// start() wires the emitter (uvc.changed is only emitted after start).
		await uvc.start(startCtx(emit));
	});
	afterEach(() => setLoader(null));

	test("registration: id, methods, capability, events", () => {
		expect(uvc.id).toBe("uvc");
		expect(uvc.methods).toEqual([
			"uvc.list",
			"uvc.describe",
			"uvc.get",
			"uvc.range",
			"uvc.set",
		]);
		expect(Object.keys(uvc.services?.capabilities ?? {})).toEqual([
			"uvc.devices",
		]);
		expect(uvc.events).toEqual(["uvc.changed"]);
		expect(uvc.requireEnabled).toBe(true);
	});

	test("uvc.list returns the cameras with vid/pid/name/controls", async () => {
		const { ok, err } = await capture("uvc.list", {});
		expect(err).toBeUndefined();
		expect(ok).toEqual([
			{
				deviceAddress: 2,
				vid: 0x1234,
				pid: 0xabcd,
				name: "Fake Cam",
				controls: ["brightness", "auto_exposure_mode"],
			},
			{
				deviceAddress: 3,
				vid: 0x5678,
				pid: 0xef01,
				name: "USB Camera",
				controls: ["brightness"],
			},
		]);
	});

	test("uvc.describe returns the control fields in set order", async () => {
		const { ok, err } = await capture("uvc.describe", {
			control: "auto_exposure_mode",
		});
		expect(err).toBeUndefined();
		expect(ok).toEqual({
			name: "auto_exposure_mode",
			fields: [
				{
					name: "bAutoExposureMode",
					type: "BITMAP",
					options: { MANUAL: 1, AUTO: 2 },
				},
			],
		});
	});

	test("uvc.get returns the current field map", async () => {
		store.set("2:brightness:wBrightness", 7);
		const { ok, err } = await capture("uvc.get", {
			deviceAddress: 2,
			control: "brightness",
		});
		expect(err).toBeUndefined();
		expect(ok).toEqual({ wBrightness: 7 });
	});

	test("uvc.range returns the min/max pair", async () => {
		const { ok, err } = await capture("uvc.range", {
			deviceAddress: 2,
			control: "brightness",
		});
		expect(err).toBeUndefined();
		expect(ok).toEqual({ min: 0, max: 10 });
	});

	test("uvc.set writes the value, returns it, and emits uvc.changed", async () => {
		const { ok, err } = await capture("uvc.set", {
			deviceAddress: 2,
			control: "brightness",
			values: [9],
		});
		expect(err).toBeUndefined();
		expect(ok).toEqual([9]);
		expect(store.get("2:brightness:wBrightness")).toBe(9);
		expect(events).toEqual([
			{
				event: "uvc.changed",
				data: { deviceAddress: 2, control: "brightness", values: [9] },
			},
		]);
	});

	test("rejects a missing deviceAddress with 400", async () => {
		const { err } = await capture("uvc.get", { control: "brightness" });
		expect(err).toBeInstanceOf(ApiError);
		expect(err?.code).toBe(400);
	});

	test("rejects a non-integer deviceAddress with 400", async () => {
		const { err } = await capture("uvc.get", {
			deviceAddress: "two",
			control: "brightness",
		});
		expect(err?.code).toBe(400);
	});

	test("rejects an unknown control listing the valid ones", async () => {
		const { err } = await capture("uvc.describe", { control: "nope" });
		expect(err).toBeInstanceOf(ApiError);
		expect(err?.code).toBe(400);
		expect(err?.message).toContain("unknown control nope");
		expect(err?.message).toContain("brightness");
	});

	test("rejects a device address with no camera", async () => {
		const { err } = await capture("uvc.get", {
			deviceAddress: 99,
			control: "brightness",
		});
		expect(err?.code).toBe(400);
		expect(err?.message).toContain("no UVC camera at device address 99");
	});

	test("rejects a values array of the wrong length", async () => {
		const { err } = await capture("uvc.set", {
			deviceAddress: 2,
			control: "brightness",
			values: [1, 2],
		});
		expect(err?.code).toBe(400);
		expect(err?.message).toContain("brightness takes 1 value(s)");
	});

	test("rejects non-numeric values", async () => {
		const { err } = await capture("uvc.set", {
			deviceAddress: 2,
			control: "brightness",
			values: ["hot"],
		});
		expect(err?.code).toBe(400);
		expect(err?.message).toContain("values entries must be numbers");
	});

	test("an in-flight control failure surfaces as 500 with the reason", async () => {
		// The real vendor rejects `get` with a plain object ({ id, error }) —
		// the wrap must keep the transfer reason visible.
		class StallingCam {
			static controls = {
				brightness: {
					name: "brightness",
					description: "b",
					type: "CT",
					wLength: 2,
					fields: [{ name: "wBrightness", offset: 0, size: 2, type: "NUMBER" }],
				},
			};
			static discover = async () => [new StallingCam()];
			deviceAddress = 2;
			name = "Stalling";
			supportedControls = ["brightness"];
			deviceDescriptor = { idVendor: 1, idProduct: 1 };
			close = () => {};
			get = () =>
				Promise.reject({
					id: "brightness",
					error: new Error("control transfer stalled"),
				});
			range = async () => ({ min: 0, max: 1 });
			set = async (...v: number[]) => v;
		}
		setLoader(StallingCam as unknown as UvcControlClass);
		const { err } = await capture("uvc.get", {
			deviceAddress: 2,
			control: "brightness",
		});
		expect(err?.code).toBe(500);
		expect(err?.message).toContain("control transfer stalled");
	});

	test("the uvc.devices capability mirrors the RPC surface", async () => {
		const dev = uvc.services?.capabilities?.["uvc.devices"] as UvcDevices;
		expect(dev).toBeDefined();
		const list = await dev.list();
		expect(list.map((d) => d.deviceAddress)).toEqual([2, 3]);
		expect(dev.describe("brightness")).toEqual({
			name: "brightness",
			fields: [{ name: "wBrightness", type: "NUMBER" }],
		});
		expect(await dev.get(2, "brightness")).toEqual({ wBrightness: 0 });
		expect(await dev.range(2, "brightness")).toEqual({
			min: 0,
			max: 10,
		});
		expect(await dev.set(2, "brightness", [4])).toEqual([4]);
		expect(store.get("2:brightness:wBrightness")).toBe(4);
	});

	test("checkDependencies is ok with cameras present", async () => {
		await expect(uvc.checkDependencies?.()).resolves.toEqual({ ok: true });
	});

	test("status reports available and the device list", async () => {
		await expect(uvc.status?.()).resolves.toEqual({
			uvc: {
				available: true,
				devices: [
					{ address: 2, name: "Fake Cam" },
					{ address: 3, name: "USB Camera" },
				],
			},
		});
	});
});

describe("uvc degraded (bus unreadable)", () => {
	afterEach(() => setLoader(null));

	test("checkDependencies reports uvc.deps_usb", async () => {
		setLoader(makeFakeUVC(new Map(), true));
		await expect(uvc.checkDependencies?.()).resolves.toEqual({
			ok: false,
			messageKey: "uvc.deps_usb",
		});
	});

	test("status reports unavailable with the reason", async () => {
		setLoader(makeFakeUVC(new Map(), true));
		const st = (await uvc.status?.()) as {
			uvc: { available: boolean; reason?: string };
		};
		expect(st.uvc.available).toBe(false);
		expect(st.uvc.reason).toContain("cannot enumerate devices");
	});

	test("RPCs answer 500 while the layer is down", async () => {
		setLoader(makeFakeUVC(new Map(), true));
		const { err } = await capture("uvc.get", {
			deviceAddress: 2,
			control: "brightness",
		});
		expect(err?.code).toBe(500);
		expect(err?.message).toContain("cannot enumerate devices");
	});

	test("checkDependencies reports uvc.deps_none with no cameras", async () => {
		// An empty bus: discover succeeds but finds nothing.
		class NoCams {
			static controls = {};
			static discover = async () => [];
			get = async () => ({});
			range = async () => ({ min: 0, max: 0 });
			set = async (...v: number[]) => v;
			close = () => {};
			deviceAddress = 0;
			name = "";
			supportedControls = [];
			deviceDescriptor = { idVendor: 0, idProduct: 0 };
		}
		setLoader(NoCams as unknown as UvcControlClass);
		await expect(uvc.checkDependencies?.()).resolves.toEqual({
			ok: false,
			messageKey: "uvc.deps_none",
		});
	});
});
