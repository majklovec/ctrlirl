// The native `usb` module is the only external dependency of this vendored
// copy; the module backend loads this file behind a guarded import so a box
// without the addon (or libusb) degrades gracefully instead of crashing.
import { EventEmitter } from "node:events";
import type { Device } from "usb";
import { getDeviceList } from "usb";
import {
	BM_REQUEST_TYPE,
	CC,
	CS,
	FIELD_TYPE,
	KEY,
	REQUEST,
	SC,
	VC,
} from "./constants";
import type { ControlSpec } from "./controls";
import controls from "./controls";

/** The options to pick a camera: any subset of the filters. */
export interface UvcControlOptions {
	/** Match the vendor id. */
	vid?: number;
	/** Match the product id. */
	pid?: number;
	/** Match the usb bus device address. */
	deviceAddress?: number;
}

/**
 * The UVC standard control names a camera advertises (per the camera
 * terminal and processing unit descriptors; undefined where the spec
 * reserves a bit).
 */
export type SupportedControls = (string | undefined)[];

/** A UVC camera on the bus, as returned by `discover()` (no handle opened). */
export interface UvcDiscoveredCamera {
	/** The usb bus device address of the camera. */
	deviceAddress: number;
	/** The product string descriptor ("USB Camera" when the device omits it). */
	name: string;
	/** The UVC standard control names the device advertises. */
	supportedControls: string[];
	/** The raw USB device descriptor. */
	deviceDescriptor: { idVendor: number; idProduct: number };
}

/** A camera handle, as returned by the constructor. */
export interface UvcCamera {
	/** The usb bus device address of the camera. */
	deviceAddress: number;
	/** The product string descriptor, when the handle knows it. */
	name?: string;
	/** The UVC standard control names the device advertises. */
	supportedControls: SupportedControls;
	/** The raw USB device descriptor. */
	deviceDescriptor: { idVendor: number; idProduct: number };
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

/** The `GET_INFO` capability bitmap of a control (`getInfo`). */
interface ControlInfo {
	// D0 Supports GET value requests Capability
	get: boolean;
	// D1 Supports SET value requests Capability
	set: boolean;
	// D2 Disabled due to automatic mode (under device control) State
	disabled: boolean;
	// D3 Autoupdate Control (see section 2.4.2.2 "Status Interrupt Endpoint")
	autoUpdate: boolean;
	// D4 Asynchronous Control (see sections 2.4.2.2 "Status Interrupt
	// Endpoint" and 2.4.4, "Control Transfer and Request Processing")
	async: boolean;
}

/** A field entry returned by `getDefault`. */
interface FieldDefault {
	value: number | boolean;
	/**
	 * The option name matching `value`, when the control names its options
	 * (absent otherwise — including for the bitmap FIXME below).
	 */
	optionKey?: string;
}

/** The parsed Processing Unit descriptor (Table 3-8). */
interface ProcessingUnitInfo {
	bUnitID: number;
	wMaxMultiplier: number;
	controls: string[];
	videoStandards: string[];
}

/** The parsed Camera Terminal descriptor (Table 3-6). */
interface CameraInputTerminalInfo {
	bTerminalID: number;
	wObjectiveFocalLengthMin: number;
	wObjectiveFocalLengthMax: number;
	wOcularFocalLength: number;
	controls: SupportedControls;
}

class UVCControl extends EventEmitter {
	/** The static control catalogue (control name → spec). */
	static controls: Record<string, ControlSpec> = controls;
	static REQUEST = REQUEST;

	/**
	 * Discover uvc devices on the bus (empty on a box without cameras).
	 */
	static discover(): Promise<UvcDiscoveredCamera[]> {
		return new Promise((resolve, reject) => {
			const promises = getDeviceList().map((device) =>
				UVCControl.validate(device),
			);
			Promise.all(promises)
				.then((results) => {
					resolve(
						results.filter((cam): cam is UvcDiscoveredCamera => Boolean(cam)),
					); // rm nulls
				})
				.catch((err) => reject(err));
		});
	}

	/**
	 * Check if device is a uvc device (resolves false when it is not)
	 * @param device the usb device
	 */
	static validate(device: Device): Promise<UvcDiscoveredCamera | false> {
		let open = false;

		return new Promise<UvcDiscoveredCamera | false>((resolve) => {
			try {
				device.open();
				open = true;
			} catch {
				resolve(false);
			}

			if (
				isWebcam(device) &&
				detectVideoControlInterface(device) !== undefined
			) {
				// the controls the device advertises (terminal + processing
				// unit, in the same order `init()` reports them)
				const descriptors = getInterfaceDescriptors(device);
				const supportedControls = descriptors.cameraInputTerminal.controls
					.concat(descriptors.processingUnit.controls)
					.filter((c): c is string => c !== undefined);

				const resolveCamera = (name: string) =>
					resolve({
						deviceAddress: device.deviceAddress,
						name,
						supportedControls,
						deviceDescriptor: {
							idVendor: device.deviceDescriptor.idVendor,
							idProduct: device.deviceDescriptor.idProduct,
						},
					});

				// NOTE: the product string descriptor index may be zero; use a fallback product name.
				if (device.deviceDescriptor.iProduct === 0) {
					device.name = "USB Camera";
					resolveCamera("USB Camera");
				} else {
					device.getStringDescriptor(
						device.deviceDescriptor.iProduct,
						(error, deviceName) => {
							if (error) return resolve(false);
							device.name = deviceName ?? undefined;
							resolveCamera(deviceName ?? "USB Camera");
						},
					);
				}
			} else {
				resolve(false);
			}
		}).finally(() => {
			if (open) {
				device.close();
			}
		});
	}

	options: UvcControlOptions;
	// all four are assigned in init() (called unconditionally from the constructor)
	device!: Device;
	videoControlInterfaceNumber!: number;
	ids!: { processingUnit: number; cameraInputTerminal: number };
	supportedControls!: SupportedControls;

	constructor(options: UvcControlOptions = {}) {
		super();
		this.options = options;
		this.init();
		if (!this.device)
			throw new Error(
				`No device found, using options: ${JSON.stringify(options)}`,
			);
	}

	init() {
		const deviceList = getDeviceList();

		if (this.options.vid && this.options.pid && this.options.deviceAddress) {
			// find cam with vid / pid / deviceAddress
			this.device = deviceList.filter((device) => {
				return (
					isWebcam(device) &&
					device.deviceDescriptor.idVendor === this.options.vid &&
					device.deviceDescriptor.idProduct === this.options.pid &&
					device.deviceAddress === this.options.deviceAddress
				);
			})[0];
		} else if (this.options.vid && this.options.pid) {
			// find a camera that matches the vid / pid
			this.device = deviceList.filter((device) => {
				return (
					isWebcam(device) &&
					device.deviceDescriptor.idVendor === this.options.vid &&
					device.deviceDescriptor.idProduct === this.options.pid
				);
			})[0];
		} else if (this.options.vid) {
			// find a camera that matches the vendor id
			this.device = deviceList.filter((device) => {
				return (
					isWebcam(device) &&
					device.deviceDescriptor.idVendor === this.options.vid
				);
			})[0];
		} else if (this.options.pid) {
			// find a camera that matches the product id
			this.device = deviceList.filter((device) => {
				return (
					isWebcam(device) &&
					device.deviceDescriptor.idProduct === this.options.pid
				);
			})[0];
		} else if (this.options.deviceAddress) {
			// find a camera that matches the deviceAddress
			this.device = deviceList.filter((device) => {
				return (
					isWebcam(device) &&
					device.deviceAddress === this.options.deviceAddress
				);
			})[0];
		} else {
			// no options... use the first camera in the device list
			this.device = deviceList.filter((device) => {
				return isWebcam(device);
			})[0];
		}

		if (this.device) {
			this.device.open();
			this.videoControlInterfaceNumber =
				detectVideoControlInterface(this.device) ?? 0;
		}

		const descriptors = getInterfaceDescriptors(this.device);
		this.ids = {
			processingUnit: descriptors.processingUnit.bUnitID,
			cameraInputTerminal: descriptors.cameraInputTerminal.bTerminalID,
		};

		this.supportedControls = descriptors.cameraInputTerminal.controls.concat(
			descriptors.processingUnit.controls,
		);
	}

	getControlParams(id: string) {
		const control = controls[id];
		if (!control) {
			throw new Error(`UVC Control identifier not recognized: ${id}`);
		}

		const controlType =
			control.type === "PU" ? "processingUnit" : "cameraInputTerminal";
		const unit = this.ids[controlType];
		const params = {
			wValue: (control.selector << 8) | 0x00,
			wIndex: (unit << 8) | this.videoControlInterfaceNumber,
			wLength: control.wLength,
		};
		return params;
	}

	/**
	 * Close the device
	 */
	close() {
		this.device.close();
	}

	/**
	 * Get the value of a control
	 * @param id the control name
	 */
	get(id: string) {
		const control = this.getControl(id);
		return new Promise<Record<string, number>>((resolve, reject) => {
			const params = this.getControlParams(id);
			this.device.controlTransfer(
				BM_REQUEST_TYPE.GET,
				REQUEST.GET_CUR,
				params.wValue,
				params.wIndex,
				params.wLength,
				(error, buffer) => {
					if (error) {
						return reject({
							id,
							error,
						});
					}
					const fields: Record<string, number> = {};
					control.fields.forEach((field) => {
						// sometimes the field doesn't take up the space it has
						const size = Math.min(field.size, buffer.byteLength);
						fields[field.name] = buffer.readIntLE(field.offset, size);
					});
					resolve(fields);
				},
			);
		});
	}

	getInfo(id: string) {
		// check if control can actually make the request
		const control = this.getControl(id);
		if (control.requests.indexOf(REQUEST.GET_INFO) === -1) {
			throw new Error(
				`GET_INFO request is not supported for ${id} on this device.`,
			);
		}

		return new Promise<ControlInfo>((resolve, reject) => {
			const params = this.getControlParams(id);
			this.device.controlTransfer(
				BM_REQUEST_TYPE.GET,
				REQUEST.GET_INFO,
				params.wValue,
				params.wIndex,
				params.wLength,
				(error, buffer) => {
					if (error) {
						return reject({
							id,
							error,
						});
					}
					const bm = bitmask(buffer.readIntLE(0, buffer.byteLength));
					const info: ControlInfo = {
						get: Boolean(bm[0]),
						set: Boolean(bm[1]),
						disabled: Boolean(bm[2]),
						autoUpdate: Boolean(bm[3]),
						// vendor quirk: reports bit 3 again, not bit 4
						async: Boolean(bm[3]),
					};
					resolve(info);
				},
			);
		});
	}

	getDefault(id: string) {
		// check if control can actually make the request
		const control = this.getControl(id);
		if (control.requests.indexOf(REQUEST.GET_DEF) === -1) {
			throw new Error(
				`GET_DEF request is not supported for ${id} on this device.`,
			);
		}

		return new Promise<Record<string, FieldDefault>>((resolve, reject) => {
			const params = this.getControlParams(id);
			this.device.controlTransfer(
				BM_REQUEST_TYPE.GET,
				REQUEST.GET_DEF,
				params.wValue,
				params.wIndex,
				params.wLength,
				(error, buffer) => {
					if (error) {
						return reject({
							id,
							error,
						});
					}

					// parse based on fields offset/size
					const fieldDefaults: Record<string, FieldDefault> = {};
					control.fields.forEach((field) => {
						// NOTE min fixes out of bounds error, but this approach doesn't account for multiple fields...
						const int = buffer.readIntLE(
							field.offset,
							Math.min(buffer.byteLength, field.size),
						);
						let result: number | boolean = int;
						if (field.type === FIELD_TYPE.BOOLEAN) {
							result = Boolean(int);
						}
						const results: FieldDefault = {
							value: result,
						};
						try {
							// FIXME: what do we do with negative numbers in bitmaps??
							// if (field.options && field.type !== 'Bitmap') {
							results.optionKey = Object.entries(field.options ?? {}).filter(
								([_key, val]) => {
									return val === result;
								},
							)[0][0];
							// }
						} catch {}
						fieldDefaults[field.name] = results;
					});

					resolve(fieldDefaults);
				},
			);
		});
	}

	getControl(id: string): ControlSpec {
		const control = controls[id];
		if (!control) throw new Error(`No control named ${id}`);
		return control;
	}

	/**
	 * Set the value of a control
	 * @param id the control name
	 * @param values one value per field, in field order
	 */
	set(id: string, ...values: number[]) {
		return new Promise<number[]>((resolve, reject) => {
			const control = this.getControl(id);
			const params = this.getControlParams(id);
			const data = Buffer.alloc(params.wLength);
			control.fields.forEach((field, i) => {
				data.writeIntLE(values[i], field.offset, field.size);
			});

			this.device.controlTransfer(
				BM_REQUEST_TYPE.SET,
				REQUEST.SET_CUR,
				params.wValue,
				params.wIndex,
				data,
				(err) => {
					if (err) reject(err);
					else resolve(values);
				},
			);
		});
	}

	/**
	 * Get the min and max range of a control
	 * @param id the control name
	 */
	range(id: string) {
		const control = controls[id];
		if (control.requests.indexOf(REQUEST.GET_MIN) === -1) {
			throw new Error(`range request not supported for ${id}`);
		}

		let min: number | number[];
		let max: number | number[];

		const params = this.getControlParams(id);
		const byteLength = control.wLength;
		const size = control.fields[0].size;

		// TODO promise wrapper for controlTransfer so we can do parallel requests
		return new Promise<void>((resolve, reject) =>
			this.device.controlTransfer(
				BM_REQUEST_TYPE.GET,
				REQUEST.GET_MIN,
				params.wValue,
				params.wIndex,
				byteLength,
				(error, buffer) => {
					if (error) return reject(error);
					min = readInts(buffer, byteLength, size);
					resolve();
				},
			),
		)
			.then(
				() =>
					new Promise<void>((resolve, reject) =>
						this.device.controlTransfer(
							BM_REQUEST_TYPE.GET,
							REQUEST.GET_MAX,
							params.wValue,
							params.wIndex,
							byteLength,
							(error, buffer) => {
								if (error) return reject(error);
								max = readInts(buffer, byteLength, size);
								resolve();
							},
						),
					),
			)
			.then(() => {
				return {
					min: min,
					max: max,
				};
			});
	}
}

/**
 * Given a USB device, iterate through all of the exposed interfaces looking
 * for the one for VideoControl.
 * @param device the usb device
 * @return the index of the VideoControl interface
 */
function detectVideoControlInterface(device: Device): number | undefined {
	const { interfaces } = device;
	for (let i = 0; i < interfaces.length; i++) {
		if (
			interfaces[i].descriptor.bInterfaceClass === CC.VIDEO &&
			interfaces[i].descriptor.bInterfaceSubClass === SC.VIDEOCONTROL
		) {
			return i;
		}
	}
}

/**
 * Check the device descriptor and assert that it is a webcam
 * @param device the usb device
 * @return true when the device is a UVC webcam
 */
function isWebcam(device: Device): boolean {
	// https://www.usb.org/defined-class-codes
	return (
		device.deviceDescriptor.bDeviceClass === 0xef &&
		device.deviceDescriptor.bDeviceSubClass === 0x02 &&
		device.deviceDescriptor.bDeviceProtocol === 0x01
	);
}

function getInterfaceDescriptors(device: Device): {
	processingUnit: ProcessingUnitInfo;
	cameraInputTerminal: CameraInputTerminalInfo;
} {
	// find the VC interface
	// VC Interface Descriptor is a concatenation of all the descriptors that are used to fully describe
	// the video function, i.e., all Unit Descriptors (UDs) and Terminal Descriptors (TDs)
	const vcInterface = device.interfaces.filter((iface) => {
		const { descriptor } = iface;
		return (
			descriptor.bInterfaceClass === CC.VIDEO &&
			descriptor.bInterfaceSubClass === SC.VIDEOCONTROL
		);
	})[0];

	// parse the descriptors in the extra field
	const data = vcInterface.descriptor.extra.toJSON().data;
	const descriptorArrays: number[][] = [];
	while (data.length) {
		const bLength = data[0];
		const arr = data.splice(0, bLength);
		descriptorArrays.push(arr);
	}

	// Table 3-6 Camera Terminal Descriptor
	const cameraInputTerminalDescriptor = descriptorArrays.filter(
		(arr) => arr[1] === CS.INTERFACE && arr[2] === VC.INPUT_TERMINAL,
	)[0];
	const cITDBuffer = Buffer.from(cameraInputTerminalDescriptor);
	const bControlSize = cITDBuffer.readIntLE(14, 1);
	const bmControls = bitmask(cITDBuffer.readIntLE(15, bControlSize));
	const cameraInputTerminal: CameraInputTerminalInfo = {
		bTerminalID: cITDBuffer.readIntLE(3, 1),
		wObjectiveFocalLengthMin: cITDBuffer.readIntLE(8, 2),
		wObjectiveFocalLengthMax: cITDBuffer.readIntLE(10, 2),
		wOcularFocalLength: cITDBuffer.readIntLE(12, 2),
		controls: [
			KEY.scanning_mode,
			KEY.auto_exposure_mode,
			KEY.auto_exposure_priority,
			KEY.absolute_exposure_time,
			KEY.relative_exposure_time,
			KEY.absolute_focus,
			KEY.relative_focus,
			KEY.absolute_iris,
			KEY.relative_iris,
			KEY.absolute_zoom,
			KEY.relative_zoom,
			KEY.absolute_pan_tilt,
			KEY.relative_pan_tilt,
			KEY.absolute_roll,
			KEY.relative_roll,
			undefined,
			undefined,
			KEY.auto_focus,
			KEY.privacy,
		].filter((name, i) => bmControls[i] && name),
	};

	// Table 3-8 Processing Unit Descriptor
	const processingUnitDescriptor = descriptorArrays.filter(
		(arr) => arr[1] === CS.INTERFACE && arr[2] === VC.PROCESSING_UNIT,
	)[0];
	const pUDBuffer = Buffer.from(processingUnitDescriptor);
	const pUControlSize = pUDBuffer.readIntLE(7, 1);
	const bmPControls = bitmask(pUDBuffer.readIntLE(8, pUControlSize));
	const bmVideoStandards = bitmask(pUDBuffer.readIntLE(8 + pUControlSize, 1));
	const processingUnit: ProcessingUnitInfo = {
		bUnitID: pUDBuffer.readIntLE(3, 1),
		wMaxMultiplier: pUDBuffer.readIntLE(3, 1),
		controls: [
			KEY.brightness,
			KEY.contrast,
			KEY.hue,
			KEY.saturation,
			KEY.sharpness,
			KEY.gamma,
			KEY.white_balance_temperature,
			KEY.white_balance_component,
			KEY.backlight_compensation,
			KEY.gain,
			KEY.power_line_frequency,
			KEY.auto_hue,
			KEY.auto_white_balance_temperature,
			KEY.auto_white_balance_component,
			KEY.digital_multiplier,
			KEY.digital_multiplier_limit,
			KEY.analog_video_standard,
			KEY.analog_lock_status,
		].filter((_name, i) => bmPControls[i]),
		videoStandards: [
			KEY.NONE,
			KEY.NTSC_525_60,
			KEY.PAL_625_50,
			KEY.SECAM_625_50,
			KEY.NTSC_625_50,
			KEY.PAL_525_60,
		].filter((_name, i) => bmVideoStandards[i]),
	};

	/*
    3.9.2.1 Input Header Descriptor
    The Input Header descriptor is used for VS interfaces that contain an IN endpoint for streaming
    video data. It provides information on the number of different format descriptors that will follow
    it, as well as the total size of all class-specific descriptors in alternate setting zero of this interface.
  */

	return {
		processingUnit,
		cameraInputTerminal,
	};
}

const bitmask = (integer: number): number[] =>
	integer
		.toString(2)
		.split("")
		.reverse()
		.map((i) => parseInt(i, 10));

function readInts(
	buffer: Buffer,
	length: number,
	fieldSize: number,
): number | number[] {
	if (length % fieldSize !== 0) throw new Error("Not equal-sized fields.");
	const output: number[] = [];
	for (let i = 0; i < length / fieldSize; i++) {
		output.push(
			readInt(
				Buffer.concat([buffer, Buffer.alloc((i + 1) * fieldSize)]).slice(
					i * fieldSize,
					(i + 1) * fieldSize,
				),
				fieldSize,
			),
		);
	}
	if (output.length === 1) {
		return output[0];
	}
	return output;
}

/**
 * Read a little-endian integer of `length` bytes (0..4 — the largest UVC
 * control field) from the start of `buffer`.
 */
function readInt(buffer: Buffer, length: number): number {
	return buffer.readIntLE(0, length);
}

export default UVCControl;
