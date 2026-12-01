/*
 * UVC module: read and write the UVC standard controls (brightness,
 * contrast, gain, exposure, focus, zoom, …) of the USB webcams on the box,
 * through the vendored node-uvc-control library (lib/uvc_control).
 *
 * The native `usb` addon is the single hard dependency. The backend loads
 * the vendor library behind a guarded dynamic import (the literal path keeps
 * it bundleable — including in the compiled single-file binary), so a box
 * without the addon (or without libusb) degrades gracefully:
 * checkDependencies reports `uvc.deps_usb`, the status says unavailable, and
 * the RPCs answer with a 500 until the dependency is in place.
 *
 * `setLoader` is the test seam: a fake library class substitutes 1:1 for
 * the vendored one (see test/uvc_module.test.ts).
 */
import type {
	BackendModule,
	Emit,
	ModuleDependencies,
	Params,
} from "../../../shared/contracts/backend_module";
import type {
	UvcControlInfo,
	UvcDevices,
} from "../../../shared/contracts/module_capabilities";
import { ApiError, requireString } from "../../../shared/params";
import log from "./log";
import type {
	UvcControlClass,
	UvcControlSpec,
	UvcDiscoveredCamera,
} from "./types";

/** The camera handle type the (fake) library produces. */
type Camera = InstanceType<UvcControlClass>;

/** The vendored library once loaded (undefined = not loaded / not loadable). */
let UVC: UvcControlClass | undefined;
let emit: Emit | undefined;
/** Why the library is missing, when it is (shown in the status fragment). */
let loadError: string | undefined;

/**
 * Load the vendored library. Guarded: the only thing that should fail is
 * the native `usb` addon (missing libusb, unsupported platform) — anything
 * else is a packaging bug and surfaces in the message.
 * Idempotent; the reason is remembered so `status()` can explain itself.
 */
export async function loadLibrary(): Promise<UvcControlClass> {
	if (UVC) return UVC;
	try {
		// The loaded class is typed through UvcControlClass (see types.ts) —
		// the double cast bridges the library's own (richer) types: its
		// control spec catalogue and `(string | undefined)[]` control list
		// are not literally the contract shapes.
		const mod = await import("./lib/uvc_control.js");
		UVC = mod.default as unknown as UvcControlClass;
		return UVC;
	} catch (e) {
		loadError = (e as Error).message;
		throw new ApiError(`usb device layer unavailable: ${loadError}`, 500);
	}
}

/**
 * Test seam: substitute the library class (a fake in test/, the real
 * vendored one in production). `null` restores the default loader.
 */
export function setLoader(lib: UvcControlClass | null): void {
	UVC = lib ?? undefined;
	loadError = lib ? undefined : loadError;
}

/** Load the library (or take the injected one) — 500 with the reason on failure. */
async function lib(): Promise<UvcControlClass> {
	return UVC ?? (await loadLibrary());
}

/** The control's spec (400 when the name is not a UVC standard control). */
function spec(l: UvcControlClass, control: string): UvcControlSpec {
	const s = l.controls[control];
	if (!s)
		throw new ApiError(
			`unknown control ${control} (expected one of ${Object.keys(l.controls).join(", ")})`,
		);
	return s;
}

/** The static definition of `control`, in the bus shape. */
function describe(l: UvcControlClass, control: string): UvcControlInfo {
	const s = spec(l, control);
	return {
		name: s.name,
		fields: s.fields.map((f) => ({
			name: f.name,
			type: f.type,
			...(f.options ? { options: { ...f.options } } : {}),
		})),
	};
}

/** The camera address parameter (an integer). */
function addr(p: Params): number {
	const n = Number(p.deviceAddress);
	if (p.deviceAddress === undefined || !Number.isInteger(n))
		throw new ApiError("deviceAddress must be an integer");
	return n;
}

/** A handle on the camera at `address` (400 when it is not a UVC camera). */
async function handleAt(l: UvcControlClass, address: number): Promise<Camera> {
	const found = await l.discover();
	const cam = found.find((c) => c.deviceAddress === address);
	if (!cam)
		throw new ApiError(
			`no UVC camera at device address ${address} (found: ${
				found.map((c) => c.deviceAddress).join(", ") || "none"
			})`,
		);
	return new l({ deviceAddress: address });
}

/** Run `fn` on the camera at `address`, always releasing the handle. */
async function withCamera<T>(
	address: number,
	fn: (cam: Camera) => Promise<T>,
): Promise<T> {
	const l = await lib();
	const cam = await handleAt(l, address);
	try {
		return await fn(cam);
	} finally {
		try {
			cam.close();
		} catch {
			// the device may already be gone — the call result stands
		}
	}
}

/** The values to write: one finite number per control field, in field order. */
function valuesFor(s: UvcControlSpec, p: Params): number[] {
	const v = p.values;
	if (!Array.isArray(v) || v.length === 0)
		throw new ApiError("values is required (an array of numbers)");
	if (v.length !== s.fields.length)
		throw new ApiError(
			`${s.name} takes ${s.fields.length} value(s) in order [${s.fields
				.map((f) => f.name)
				.join(", ")}], got ${v.length}`,
		);
	for (const n of v)
		if (typeof n !== "number" || !Number.isFinite(n))
			throw new ApiError("values entries must be numbers");
	return v as number[];
}

/** The `uvc.devices` capability — the same surface the RPCs expose. */
const uvcDevices: UvcDevices = {
	list: async () => {
		const l = await lib();
		return (await l.discover()).map((cam) => ({
			deviceAddress: cam.deviceAddress,
			vid: cam.deviceDescriptor.idVendor >>> 0,
			pid: cam.deviceDescriptor.idProduct >>> 0,
			name: cam.name ?? "USB Camera",
			controls: [...cam.supportedControls],
		}));
	},
	describe: (control) => {
		if (!UVC) throw new ApiError("usb device layer unavailable", 500);
		return describe(UVC, control);
	},
	get: (address, control) => withCamera(address, (cam) => cam.get(control)),
	range: (address, control) => withCamera(address, (cam) => cam.range(control)),
	set: (address, control, values) =>
		withCamera(address, (cam) => cam.set(control, ...values)).then(
			() => values,
		),
};

const registration: BackendModule = {
	kind: "device",
	id: "uvc",
	title: "UVC cameras",
	titleKey: "uvc.title",
	configDefaults: {},
	requireEnabled: true,
	methods: ["uvc.list", "uvc.describe", "uvc.get", "uvc.range", "uvc.set"],
	events: ["uvc.changed"],
	log,
	services: { capabilities: { "uvc.devices": uvcDevices } },
	async start(ctx) {
		emit = ctx.emit;
		// Surface a missing usb layer early (non-fatal — the module stays
		// available:false until the dependency is installed).
		try {
			const l = await lib();
			const cams = await l.discover();
			ctx.log("uvc", `${cams.length} UVC camera(s) on the bus`);
		} catch (e) {
			ctx.log("uvc", `UVC layer unavailable: ${(e as Error).message}`);
		}
	},
	async stop() {
		// Every call closes its own handle — nothing to release here.
		emit = undefined;
	},
	async status() {
		try {
			const l = await lib();
			const cams = await l.discover();
			return {
				uvc: {
					available: true,
					devices: cams.map((c) => ({
						address: c.deviceAddress,
						name: c.name ?? "USB Camera",
					})),
				},
			};
		} catch (e) {
			return {
				uvc: {
					available: false,
					reason: loadError ?? (e as Error).message,
					devices: [],
				},
			};
		}
	},
	/** Modules panel preflight: usb layer present, at least one camera? */
	async checkDependencies(): Promise<ModuleDependencies> {
		let cams: UvcDiscoveredCamera[] | undefined;
		try {
			const l = await lib();
			cams = await l.discover();
		} catch {
			return { ok: false, messageKey: "uvc.deps_usb" };
		}
		if (cams.length === 0) return { ok: false, messageKey: "uvc.deps_none" };
		return { ok: true };
	},
	async dispatch(method, p: Params) {
		try {
			switch (method) {
				case "uvc.list":
					return uvcDevices.list();
				case "uvc.describe": {
					const l = await lib();
					return describe(l, requireString(p, "control"));
				}
				case "uvc.get": {
					const control = requireString(p, "control");
					return await withCamera(addr(p), (cam) => cam.get(control));
				}
				case "uvc.range": {
					const control = requireString(p, "control");
					return await withCamera(addr(p), (cam) => cam.range(control));
				}
				case "uvc.set": {
					const l = await lib();
					const control = requireString(p, "control");
					const values = valuesFor(spec(l, control), p);
					const address = addr(p);
					const written = await withCamera(address, (cam) =>
						cam.set(control, ...values),
					);
					emit?.("uvc.changed", {
						deviceAddress: address,
						control,
						values: written,
					});
					return written;
				}
				default:
					throw new ApiError(`unknown method ${method}`);
			}
		} catch (e) {
			// Vendor rejections are plain objects ({ id, error } or the usb
			// transfer error) as well as Errors — keep the reason visible.
			if (e instanceof ApiError) throw e;
			const reason =
				e && typeof e === "object" && "error" in e
					? String(
							(e as { error?: { message?: string } }).error?.message ??
								(e as { error?: unknown }).error,
						)
					: e instanceof Error
						? e.message
						: String(e);
			throw new ApiError(reason, 500);
		}
	},
};

export default registration;
