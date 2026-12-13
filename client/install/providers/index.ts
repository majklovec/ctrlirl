/*
 * The real provider bundle for the device CLI. Every provider shares one
 * `RunOpts` so the raw command log (and a test `fake`, if injected) is
 * observable from one place.
 */

import type { RunOpts } from "../host";
import type { InstallProvider } from "../provider";
import { firewallProvider } from "./firewall";
import { hooksProvider } from "./hooks";
import { overlayProvider } from "./overlay";
import { packagesProvider } from "./packages";
import { sysctlProvider } from "./sysctl";
import { systemdProvider } from "./systemd";
import { udevProvider } from "./udev";

export function realProviderBundle(runOpts: RunOpts = {}): InstallProvider[] {
	return [
		packagesProvider(runOpts),
		overlayProvider(runOpts),
		udevProvider(runOpts),
		sysctlProvider(runOpts),
		firewallProvider(runOpts),
		systemdProvider(runOpts),
		hooksProvider(runOpts),
	];
}
