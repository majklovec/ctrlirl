/*
 * The type surface of the vendored `UVCControl` library
 * (lib/uvc_control.ts) — the backend talks to the library only
 * through these shapes, so tests can substitute a fake class 1:1 — plus the
 * shared status fragment (backend `status()`, frontend card).
 */

/** One connected camera in the `uvc` status fragment. */
export interface UvcDeviceStatus {
	address: number;
	name: string;
}

/** The `uvc` status fragment (`status.uvc`). */
export interface UvcStatus {
	available: boolean;
	/** Why the usb layer is missing, when it is. */
	reason?: string;
	devices: UvcDeviceStatus[];
}

/** One field of a control definition in the library's static catalogue. */
export interface UvcControlFieldSpec {
	/** The field name (e.g. `wBrightness`, `bPan`, `bTilt`). */
	name: string;
	/** Byte offset of the field in the control payload. */
	offset: number;
	/** The field size in bytes. */
	size: number;
	/** The spec field type. */
	type: "NUMBER" | "BITMAP" | "BOOLEAN";
	/** Named bit values (e.g. `{ MANUAL: 1 }`), when the catalogue names them. */
	options?: Record<string, number>;
}

/** A UVC standard control from the library's static catalogue (no device access). */
export interface UvcControlSpec {
	/** The catalogue key (control name, e.g. `brightness`). */
	name: string;
	description: string;
	/** Which descriptor carries the control. */
	type: "CT" | "PU" | "VS";
	/** The control payload size in bytes. */
	wLength: number;
	/** The control's fields, in payload order (the `set` value order). */
	fields: UvcControlFieldSpec[];
}

/** A UVC camera on the bus, as returned by `UVCControl.discover()` (no handle opened). */
export interface UvcDiscoveredCamera {
	deviceAddress: number;
	/** The product string descriptor ("USB Camera" when the device omits it). */
	name: string;
	/** The UVC standard control names the device advertises. */
	supportedControls: string[];
	/** The raw USB device descriptor (`idVendor` / `idProduct`). */
	deviceDescriptor: { idVendor: number; idProduct: number };
}

/** A camera handle, as returned by the `UVCControl` constructor. */
export interface UvcCamera {
	deviceAddress: number;
	/** The product string descriptor, when the handle knows it. */
	name?: string;
	/** The raw USB device descriptor (`idVendor` / `idProduct`). */
	deviceDescriptor: { idVendor: number; idProduct: number };
	/** The UVC standard control names the device advertises. */
	supportedControls: string[];
	/** Close the (opened) device handle. */
	close(): void;
	/** The current value of `control` — one entry per field. */
	get(control: string): Promise<Record<string, number>>;
	/**
	 * The min/max of `control` — a single number pair for single-field
	 * controls, per-field arrays for multi-field ones.
	 */
	range(
		control: string,
	): Promise<{ min: number; max: number } | { min: number[]; max: number[] }>;
	/** Set `control` to `values` (one per field, in field order). */
	set(control: string, ...values: number[]): Promise<number[]>;
}

/** The `UVCControl` class exported by the vendored library. */
export interface UvcControlClass {
	/** The static control catalogue (control name → spec). */
	controls: Record<string, UvcControlSpec>;
	/** The UVC cameras on the bus (empty on a box without cameras). */
	discover(): Promise<UvcDiscoveredCamera[]>;
	/** A camera handle — the constructor opens the device, `close()` it when done. */
	new (options: { deviceAddress?: number }): UvcCamera;
}
