/**
 * Sysfs driver for the Pi board LEDs — `/sys/class/leds/{blue,green}_led/trigger`.
 *
 * Sync on purpose: sysfs writes are instantaneous and the callers (the led
 * backend and its `led.control` capability) are sync too. `basePath` is
 * injectable so tests can run against a temp dir.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { LedTrigger } from "../../../shared/contracts/module_capabilities";

/** The triggers the board LED sysfs accepts. */
export const VALID_TRIGGERS = ["none", "default-on", "heartbeat"] as const;

export type { LedTrigger } from "../../../shared/contracts/module_capabilities";

export type LedColor = "blue" | "green";

/**
 * Reads and writes the active trigger of the blue / green board LEDs.
 * Errors are descriptive: missing files name the path, permission failures
 * hint at running as root.
 */
export class LedController {
	#basePath: string;

	/**
	 * @param opts.basePath - LED sysfs root (default `/sys/class/leds`).
	 */
	constructor(opts: { basePath?: string } = {}) {
		this.#basePath = opts.basePath ?? "/sys/class/leds";
	}

	/** The active trigger of the blue LED. */
	get blue(): string {
		return this.#read("blue");
	}
	set blue(trigger: LedTrigger) {
		this.#write("blue", trigger);
	}

	/** The active trigger of the green LED. */
	get green(): string {
		return this.#read("green");
	}
	set green(trigger: LedTrigger) {
		this.#write("green", trigger);
	}

	#path(color: LedColor): string {
		return `${this.#basePath}/${color}_led/trigger`;
	}

	#read(color: LedColor): string {
		const path = this.#path(color);
		if (!existsSync(path))
			throw new Error(`LED trigger file not found: ${path}`);

		// sysfs lists triggers as "none default-on [heartbeat]" — the active
		// one is bracketed.
		const text = readFileSync(path, "utf8");
		const match = text.match(/\[([^\]]+)\]/);
		return match ? match[1] : (text.trim().split(/\s+/)[0] ?? "");
	}

	#write(color: LedColor, trigger: LedTrigger): void {
		if (!(VALID_TRIGGERS as readonly string[]).includes(trigger)) {
			throw new Error(
				`Invalid trigger: ${trigger}. Must be one of: ${VALID_TRIGGERS.join(", ")}`,
			);
		}

		const path = this.#path(color);
		if (!existsSync(path))
			throw new Error(`LED trigger file not found: ${path}`);

		try {
			writeFileSync(path, trigger);
		} catch (err) {
			throw new Error(
				`Failed to write "${trigger}" to ${path}: ${(err as Error).message} ` +
					`(are you running as root?)`,
			);
		}
	}
}
