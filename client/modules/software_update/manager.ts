/*
 * SoftwareUpdateManager — periodic + manual `apt-get` updates, streamed.
 *
 * Ported from TODO/update.md (Bun `$` shell, non-streaming `apt-get update`,
 * streaming `apt-get -y dist-upgrade`), wired to the device module contract:
 * the apt/OS boundary is injected (`SoftwareUpdateDelegates`) so the periodic
 * back-off, the streaming progress accounting and the reboot detection can be
 * unit-tested without ever touching a real package manager.
 *
 * The manager owns all update state; the backend registration (backend.ts)
 * exposes it over RPC (`update.*`) and surfaces the live frames on the
 * `update.progress` event.
 */
import type {
	AptUpdateResult,
	SoftwareUpdateOptions,
	UpdateProgress,
	UpdateStatus,
} from "./types";

/** How often a healthy check re-runs; a failing one backs off to a short retry. */
const ONE_HOUR = 60 * 60 * 1000;
const ONE_MINUTE = 60 * 1000;
const SHORT_RETRY = 10 * 1000;
const MAX_SHORT_RETRIES = 12;

/** The `-y` + keep-config args every `dist-upgrade` runs with. */
const COMMON_ARGS = [
	"-y",
	"-o",
	"Dpkg::Options::=--force-confdef",
	"-o",
	"Dpkg::Options::=--force-confold",
];

/**
 * Count the packages a pending upgrade touches, from apt's verbose output
 * (`N upgraded, M to remove …` first, then the "following packages" block).
 * Pure: exported for the parser tests.
 */
export function parseUpgradePackageCount(output: string): number | undefined {
	const match = output.match(/(\d+) upgraded,/);
	if (match) return parseInt(match[1], 10);

	const lines = output.split("\n");
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].includes("The following packages will be upgraded:")) {
			let count = 0;
			for (let j = i + 1; j < lines.length && lines[j].trim() !== ""; j++)
				count += lines[j].trim().split(/\s+/).length;
			return count;
		}
	}
	return undefined;
}

/**
 * Every package name apt reports it is unpacking / setting up. Pure: exported
 * for the parser tests (the reboot detection compares this against the
 * reboot package list).
 */
export function parseAptUpgradedPackages(aptLog: string): string[] {
	const packages = new Set<string>();
	const unpackRe = /Unpacking\s+(\S+)/g;
	const setupRe = /Setting up\s+(\S+)/g;
	let m: RegExpExecArray | null;
	while ((m = unpackRe.exec(aptLog)) !== null) packages.add(m[1]);
	while ((m = setupRe.exec(aptLog)) !== null) packages.add(m[1]);
	return Array.from(packages);
}

export class SoftwareUpdateManager {
	private readonly opts: SoftwareUpdateOptions;
	private readonly getMs: () => number;

	// Periodic-loop state
	private nextCheckTime: number;
	private checkTimer: ReturnType<typeof setTimeout> | null = null;
	failures = 0;

	// APT state
	/** An `apt-get update` (package-list fetch) is in flight. */
	checking = false;
	/** A `dist-upgrade` is in flight. */
	updating = false;
	private current: UpdateProgress | null = null;

	available: number | null = null;
	lastCheck: number | null = null;
	lastResult: number | string | null = null;

	constructor(opts: SoftwareUpdateOptions) {
		this.opts = opts;
		this.getMs = opts.getMs ?? (() => Date.now());
		this.nextCheckTime = this.getMs();
		// apt-get must never prompt (Bun `$` inherits process.env).
		process.env.DEBIAN_FRONTEND = "noninteractive";
	}

	/** Whether automatic periodic checks are on. */
	get auto(): boolean {
		return this.opts.auto;
	}

	/** Flip the auto flag (a `modules.configure` toggle) and reschedule. */
	setAuto(value: boolean): void {
		this.opts.auto = value;
		if (value) this.startPeriodicCheck();
		else this.stopPeriodicCheck();
	}

	/** The live progress frame while an update runs (null otherwise). */
	get progress(): UpdateProgress | null {
		return this.current;
	}

	/** Start the periodic loop (no-op when auto updates are off). */
	startPeriodicCheck(): void {
		if (!this.opts.auto) return;
		void this.scheduleNextCheck();
	}

	/** Cancel any pending timer. */
	stopPeriodicCheck(): void {
		if (this.checkTimer) {
			clearTimeout(this.checkTimer);
			this.checkTimer = null;
		}
	}

	/** The module's status snapshot (the `update.status` payload + status fragment). */
	status(): UpdateStatus {
		return {
			auto: this.opts.auto,
			updating: this.updating,
			checking: this.checking,
			available: this.available,
			lastCheck: this.lastCheck,
			lastResult: this.lastResult,
			failures: this.failures,
			progress: this.current,
		};
	}

	/**
	 * Manual update (mirrors the spec's `startSoftwareUpdate`). Refused while a
	 * stream is live, another update runs, or auto updates are off. Runs the
	 * package-list check first; a failed check aborts before touching packages.
	 */
	async startSoftwareUpdate(): Promise<void> {
		if (!this.opts.auto || this.opts.isStreaming() || this.updating) return;

		this.current = { downloading: 0, unpacking: 0, setting_up: 0, total: 0 };
		this.broadcast();

		const err = await this.checkForSoftwareUpdates();
		if (err !== null) {
			this.current.result =
				"Failed to fetch the updated package list; aborting the update.";
			this.broadcast();
			this.current = null;
			this.lastResult = err;
			return;
		}

		await this.doSoftwareUpdate();
	}

	// ── periodic check ─────────────────────────────────────────────

	/**
	 * The timer-driven back-off loop: wait until `nextCheckTime`, run a check,
	 * then re-arm for the next slot. The cadence itself lives in
	 * {@link runCheck} (public, timer-free) so the back-off is unit-testable.
	 */
	private async scheduleNextCheck(): Promise<void> {
		if (this.checkTimer) {
			clearTimeout(this.checkTimer);
			this.checkTimer = null;
		}

		const now = this.getMs();
		if (now < this.nextCheckTime) {
			this.checkTimer = setTimeout(
				() => void this.scheduleNextCheck(),
				this.nextCheckTime - now,
			);
			return;
		}

		await this.runCheck();
		this.checkTimer = setTimeout(
			() => void this.scheduleNextCheck(),
			this.nextCheckTime - this.getMs(),
		);
	}

	/**
	 * One check-and-reschedule cycle (the cadence body, no timers): refresh the
	 * package lists, then pick the next delay — 1 h on success, 10 s while
	 * failing (up to 12) then 1 min. Returns the chosen delay.
	 */
	async runCheck(): Promise<number> {
		const err = await this.checkForSoftwareUpdates();

		let delay = ONE_HOUR;
		if (err !== null) {
			this.failures++;
			delay = this.failures < MAX_SHORT_RETRIES ? SHORT_RETRY : ONE_MINUTE;
		} else {
			this.failures = 0;
		}

		this.nextCheckTime = this.getMs() + delay;
		return delay;
	}

	// ── apt-get update (short, non-streaming) ─────────────────────

	/**
	 * Refresh the package lists. Returns null on success, else a message; also
	 * records `available` + `lastCheck` on success.
	 */
	async checkForSoftwareUpdates(): Promise<string | null> {
		this.checking = true;
		try {
			const r: AptUpdateResult = await this.opts.delegates.runAptUpdate();
			if (r.ok) {
				this.available = await this.opts.delegates.countUpgradable();
				this.lastCheck = this.getMs();
				return null;
			}
			return `apt-get update failed (exit ${r.code}): ${r.stderr}`;
		} catch (e) {
			return e instanceof Error ? e.message : String(e);
		} finally {
			this.checking = false;
		}
	}

	/**
	 * The streaming `apt-get -y dist-upgrade` (or a targeted install when held
	 * back). Drives the progress accounting from the chunk stream, flags a
	 * reboot when a reboot-package is upgraded, and reboots/exits on success.
	 */
	private async doSoftwareUpdate(): Promise<void> {
		if (!this.opts.auto || this.opts.isStreaming()) return;
		this.updating = true;
		if (this.current === null)
			this.current = { downloading: 0, unpacking: 0, setting_up: 0, total: 0 };

		let rebootAfterUpgrade = false;
		const rebootPackageList = this.opts.rebootPackageList ?? [];
		let aptLog = "";
		let aptErr = "";

		const verb = this.opts.aptHeldBackPackages
			? [
					"install",
					...(Array.isArray(this.opts.aptHeldBackPackages)
						? this.opts.aptHeldBackPackages
						: this.opts.aptHeldBackPackages.split(/\s+/).filter(Boolean)),
				]
			: ["dist-upgrade"];

		// Bun `$` interpolates arrays as separate argv entries (no arg splitting).
		const proc = await this.opts.delegates.spawnUpgrade([
			...COMMON_ARGS,
			...verb,
		]);
		const decoder = new TextDecoder();

		// Drain stderr in parallel so the stdout pipe never blocks.
		const stderrDone = (async () => {
			try {
				for await (const chunk of proc.stderr)
					aptErr += decoder.decode(chunk, { stream: true });
			} catch {
				/* the child ended; stop draining */
			}
		})();

		// Stream stdout and drive the progress UI.
		try {
			for await (const chunk of proc.stdout) {
				const data = decoder.decode(chunk, { stream: true });
				aptLog += data;
				if (this.feedProgress(data)) this.broadcast();
			}
		} catch {
			/* the child ended mid-stream; fall through to the exit code */
		}

		await stderrDone;
		const code = await proc.exitCode;

		this.current.result = code === 0 ? 0 : aptErr;
		this.lastResult = code === 0 ? 0 : aptErr;
		this.broadcast();
		this.current = null;
		this.updating = false;

		this.opts.delegates.log?.(`apt log: ${aptLog}`);
		this.opts.delegates.log?.(`apt stderr: ${aptErr}`);

		// Reboot detection runs on the FULL log — the spec's in-loop check (at
		// the moment the package count first appears) sees no "Unpacking"/
		// "Setting up" lines yet, so it would never fire.
		if (rebootPackageList.length > 0)
			rebootAfterUpgrade = parseAptUpgradedPackages(aptLog).some((pkg) =>
				rebootPackageList.includes(pkg),
			);

		if (code === 0) {
			if (rebootAfterUpgrade) this.opts.delegates.spawnReboot();
			this.opts.delegates.exit(0);
		}
	}

	/** Feed one stdout chunk into the progress counters (apt emits the
	 * milestones in order: total → downloads → unpacking → setting up);
	 * returns whether the frame changed and must be broadcast. */
	private feedProgress(data: string): boolean {
		if (!this.current) return false;
		let sendUpdate = false;

		// 1. Total package count
		if (this.current.total === 0) {
			const count = parseUpgradePackageCount(data);
			if (count !== undefined) {
				this.current.total = count;
				sendUpdate = true;
			}
		}

		// 2. Download progress
		if (this.current.downloading !== this.current.total) {
			const getMatch = data.match(/Get:(\d+)/);
			if (getMatch) {
				const i = parseInt(getMatch[1], 10);
				if (i > this.current.downloading) {
					this.current.downloading = Math.min(i, this.current.total);
					sendUpdate = true;
				}
			}
		}

		// 3. Unpacking
		const unpacking = data.match(/Unpacking /g);
		if (unpacking) {
			this.current.downloading = this.current.total;
			this.current.unpacking += unpacking.length;
			this.current.unpacking = Math.min(
				this.current.unpacking,
				this.current.total,
			);
			sendUpdate = true;
		}

		// 4. Setting up
		const settingUp = data.match(/Setting up /g);
		if (settingUp) {
			this.current.setting_up += settingUp.length;
			this.current.setting_up = Math.min(
				this.current.setting_up,
				this.current.total,
			);
			sendUpdate = true;
		}

		return sendUpdate;
	}

	/** Broadcast the live frame (the backend wires this to `update.progress`). */
	private broadcast(): void {
		if (this.current) this.opts.onProgress({ ...this.current });
	}
}
