import { readFileSync } from "node:fs";
import { join } from "node:path";

let sysfsNetDir = "/sys/class/net";

/** Test seam: point operstate reads at a fixture directory. */
export function setSysfsNetForTest(dir: string | null): void {
    sysfsNetDir = dir ?? "/sys/class/net";
}

/**
 * Carrier state of a machine interface: `false` only when the OS explicitly
 * reports it down. Read failures are lenient and report `up`.
 */
export function carrierUp(name: string): boolean {
    try {
        return (
            readFileSync(join(sysfsNetDir, name, "operstate"), "utf8").trim() !==
            "down"
        );
    } catch {
        return true;
    }
}

/** A present netdev always has a readable operstate file. */
export function ifaceNetdevExists(name: string): boolean {
    try {
        readFileSync(join(sysfsNetDir, name, "operstate"), "utf8");
        return true;
    } catch {
        return false;
    }
}

/** Negotiated link speed in Mb/s; unknown or unsupported speeds are omitted. */
export function linkSpeed(name: string): number | undefined {
    try {
        const mbps = parseInt(
            readFileSync(join("/sys/class/net", name, "speed"), "utf8").trim(),
            10,
        );
        return mbps > 0 && mbps < 0xffffffff ? mbps : undefined;
    } catch {
        return undefined;
    }
}
