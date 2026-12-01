// Minimal ambient declarations for the native `usb` package (it ships no
// types) — just the surface the uvc module's vendored library uses.
declare module "usb" {
    /** The USB device descriptor (subset used by the uvc library). */
    export interface DeviceDescriptor {
        idVendor: number;
        idProduct: number;
        bDeviceClass: number;
        bDeviceSubClass: number;
        bDeviceProtocol: number;
        /** String descriptor index of the product name (0 when absent). */
        iProduct: number;
    }

    /** The interface descriptor (subset used by the uvc library). */
    export interface InterfaceDescriptor {
        bInterfaceClass: number;
        bInterfaceSubClass: number;
        /** Class-specific descriptor data of the interface. */
        extra: {
            toJSON(): { data: number[] };
        };
    }

    export interface Interface {
        descriptor: InterfaceDescriptor;
    }

    export class Device {
        deviceDescriptor: DeviceDescriptor;
        interfaces: Interface[];
        /** The usb bus device address. */
        deviceAddress: number;
        /** Product name (set by the uvc library). */
        name?: string;
        /** Open the device handle (throws when the device is busy). */
        open(): void;
        /** Close the device handle. */
        close(): void;
        /** Read a string descriptor by index. */
        getStringDescriptor(
            index: number,
            callback: (error: Error | null, descriptor: string | null) => void,
        ): void;
        /** Synchronous-style control transfer (callback API). */
        controlTransfer(
            requestType: number,
            request: number,
            value: number,
            index: number,
            data: number | Buffer,
            callback: (error: Error | null, data: Buffer) => void,
        ): void;
    }

    /** The usb devices currently on the bus. */
    export function getDeviceList(): Device[];
}
