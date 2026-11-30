/*
 * Software-update wire shapes. The `update.progress` event carries a live
 * `UpdateProgress` frame while an `apt-get dist-upgrade` runs; the RPC methods
 * return the `UpdateStatus` snapshot and the manager's injectables.
 *
 * Everything is in-memory: nothing here is persisted (a reboot after a kernel
 * update wipes the box state anyway, and a fresh check is cheap).
 */

/** The live progress of an in-flight `apt-get dist-upgrade`. */
export interface UpdateProgress {
	downloading: number;
	unpacking: number;
	setting_up: number;
	total: number;
	/** Terminal result: `0` on success, an error string on failure. */
	result?: number | string;
}

/** The manager's full status, returned by `update.status`. */
export interface UpdateStatus {
	/** Automatic periodic package-list checks are enabled. */
	auto: boolean;
	/** A manual/auto `dist-upgrade` is in flight. */
	updating: boolean;
	/** An `apt-get update` (package-list fetch) is in flight. */
	checking: boolean;
	/** Packages awaiting an upgrade (null until a check has run). */
	available: number | null;
	/** Epoch ms of the last successful package-list check (null before it). */
	lastCheck: number | null;
	/** Terminal result of the last update: `0` on success, a message on
	 * failure, null when nothing has run. */
	lastResult: number | string | null;
	/** Consecutive check failures (drives the back-off). */
	failures: number;
	/** The live progress while `updating` is true (null otherwise). */
	progress: UpdateProgress | null;
}

/** A spawnable subprocess surface the manager streams from (Bun's
 * `ShellPromise` / `ChildProcess` fit this; tests inject fakes). */
export interface UpgradeProcess {
	/** Piped stdout, chunked (apt's `Get:`/`Unpacking`/`Setting up` lines). */
	stdout: AsyncIterable<Uint8Array>;
	/** Piped stderr (kept separate so the stdout pipe never blocks). */
	stderr: AsyncIterable<Uint8Array>;
	/** Resolves to the process exit code. */
	exitCode: Promise<number>;
}

/** The result of one `apt-get update` (package-list fetch). */
export interface AptUpdateResult {
	ok: boolean;
	code: number;
	stderr: string;
}

/** The apt/OS boundary the manager drives — injectable so tests never shell out. */
export interface SoftwareUpdateDelegates {
	/** Fetch + refresh the package lists. */
	runAptUpdate: () => Promise<AptUpdateResult>;
	/** Launch the `dist-upgrade` (or targeted install) and stream it. */
	spawnUpgrade: (verb: string[]) => Promise<UpgradeProcess>;
	/** Count the packages awaiting an upgrade. */
	countUpgradable: () => Promise<number>;
	/** Reboot the box (only ever called after a successful, reboot-required update). */
	spawnReboot: () => void;
	/** Exit the process (the spec's `process.exit(0)` after a clean update). */
	exit: (code: number) => void;
	/** Structural log line (the device event log). */
	log?: (message: string) => void;
}

/** The `update.check` RPC result (a forced package-list refresh). */
export interface UpdateCheckResult {
	ok: boolean;
	available: number | null;
	lastCheck: number | null;
	error: string | null;
}

/** The full constructor options of the `SoftwareUpdateManager`. */
export interface SoftwareUpdateOptions {
	/** Automatic periodic checks on (the module's `auto` slice field). */
	auto: boolean;
	/** Monotonic-ish clock in ms (injectable for the back-off tests). */
	getMs?: () => number;
	/** Packages whose upgrade forces a reboot. */
	rebootPackageList?: string[];
	/** When set, `install` just these instead of `dist-upgrade`. */
	aptHeldBackPackages?: string | string[];
	/** Runtime delegates (apt / OS boundary). */
	delegates: SoftwareUpdateDelegates;
	/** True while a stream is live (an update is then refused). */
	isStreaming: () => boolean;
	/** Push one live status frame to the UI (`update.progress`). */
	onProgress: (progress: UpdateProgress) => void;
}
