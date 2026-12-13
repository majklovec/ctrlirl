/*
 * The production apt/OS delegates for the SoftwareUpdateManager (Bun `$`
 * shell). The manager takes these as injectables (types.ts); tests supply
 * fakes and never touch the real package manager. apt never prompts:
 * DEBIAN_FRONTEND=noninteractive is set by the manager.
 */
import { $ } from "bun";
import type {
	AptUpdateResult,
	SoftwareUpdateDelegates,
	UpgradeProcess,
} from "./types";

/** Build a delegate set wired to the box's real apt / reboot. */
export function aptDelegates(
	log?: (message: string) => void,
): SoftwareUpdateDelegates {
	return {
		runAptUpdate: async (): Promise<AptUpdateResult> => {
			try {
				const r = await $`apt-get update`.quiet().nothrow();
				return {
					ok: r.exitCode === 0,
					code: r.exitCode,
					stderr: r.stderr.toString().trim(),
				};
			} catch (e) {
				return {
					ok: false,
					code: -1,
					stderr: e instanceof Error ? e.message : String(e),
				};
			}
		},
		// Bun `$` interpolates the argv array as separate, unsplit arguments —
		// `Dpkg::Options::=--force-confdef` survives intact.
		// Bun.spawn (not `$`) for the streaming upgrade: a real argv array (no
		// shell to mangle `Dpkg::Options::=--force-confdef`) and properly typed
		// `stdout`/`stderr` ReadableStreams + `exited`.
		spawnUpgrade: async (verb: string[]): Promise<UpgradeProcess> => {
			const proc = Bun.spawn(["apt-get", ...verb], {
				stdout: "pipe",
				stderr: "pipe",
				env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" },
			});
			return {
				stdout: proc.stdout,
				stderr: proc.stderr,
				exitCode: proc.exited,
			};
		},
		// Count the `/`-separated lines of `apt list --upgradable` (the spec's
		// placeholder count).
		countUpgradable: async (): Promise<number> => {
			const r = await $`apt list --upgradable`.quiet().nothrow();
			if (r.exitCode !== 0)
				throw new Error(
					`apt list --upgradable failed: ${r.stderr.toString().trim()}`,
				);
			return r.stdout
				.toString()
				.split("\n")
				.filter((l) => l.includes("/")).length;
		},
		spawnReboot: () => {
			log?.("Reboot required after update — restarting the box.");
			// Bun.spawn (not `$`) so the reboot is not tied to our lifetime.
			Bun.spawn(["reboot"], { stdio: ["ignore", "ignore", "ignore"] });
		},
		exit: (code: number) => process.exit(code),
		log,
	};
}
