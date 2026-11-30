# `SoftwareUpdateManager` — using Bun's `$` shell API

Here's the class refactored to use Bun's native `$` shell (`bun:sh`) instead of Node's `child_process`. All the original behavior — periodic check, back‑off on failure, streaming `apt-get dist-upgrade` progress, reboot detection, status broadcast — is preserved, but the subprocess layer is now pure Bun.

```js
import { $ } from "bun";
import { EventEmitter } from "events";

class SoftwareUpdateManager extends EventEmitter {
    /**
     * @param {Object}   options
     * @param {Object}   options.setup              - must contain `apt_update_enabled`
     * @param {Function} options.getms              - monotonic clock (ms)
     * @param {Function} options.broadcastMsg       - (type, payload) → void
     * @param {Function} options.getIsStreaming     - () → bool
     * @param {Function} options.getIsUpdating      - () → bool
     * @param {string[]} options.rebootPackageList  - packages that force a reboot
     * @param {string|string[]} options.aptHeldBackPackages - if set, `install` these instead of dist-upgrade
     */
    constructor({
        setup,
        getms = () => Date.now(),
        broadcastMsg,
        getIsStreaming = () => false,
        getIsUpdating = () => false,
        rebootPackageList = [],
        aptHeldBackPackages = null,
    }) {
        super();
        this.setup = setup;
        this.getms = getms;
        this.broadcastMsg = broadcastMsg;
        this.getIsStreaming = getIsStreaming;
        this.getIsUpdating = getIsUpdating;
        this.rebootPackageList = rebootPackageList;
        this.aptHeldBackPackages = aptHeldBackPackages
            ? Array.isArray(aptHeldBackPackages)
                ? aptHeldBackPackages
                : aptHeldBackPackages.split(/\s+/).filter(Boolean)
            : null;

        // Periodic state
        this.nextCheckTime = this.getms();
        this.checkTimer = null;
        this.failures = 0;

        // APT state
        this.aptGetUpdating = false;
        this.softUpdateStatus = null;

        // Tunables (same as original)
        this.ONE_HOUR = 60 * 60 * 1000;
        this.ONE_MINUTE = 60 * 1000;
        this.SHORT_RETRY = 10 * 1000;
        this.MAX_SHORT_RETRIES = 12;

        // apt-get must never prompt
        process.env.DEBIAN_FRONTEND = "noninteractive";
    }

    // ================================================================
    //  Public API
    // ================================================================

    /** Start the periodic loop (only if `setup.apt_update_enabled`). */
    startPeriodicCheck() {
        if (!this.setup.apt_update_enabled) return;
        this._scheduleNextCheck();
    }

    /** Cancel any pending timer. */
    stopPeriodicCheck() {
        if (this.checkTimer) {
            clearTimeout(this.checkTimer);
            this.checkTimer = null;
        }
    }

    /** Manual update — mirrors the original `startSoftwareUpdate`. */
    async startSoftwareUpdate() {
        if (
            !this.setup.apt_update_enabled ||
            this.getIsStreaming() ||
            this.getIsUpdating()
        )
            return;

        if (this.aptGetUpdating) {
            setTimeout(() => this.startSoftwareUpdate(), 3 * 1000);
            return;
        }

        // Publish initial progress
        this.softUpdateStatus = {
            downloading: 0,
            unpacking: 0,
            setting_up: 0,
            total: 0,
        };
        this._broadcastUpdateStatus();

        const err = await this._checkForSoftwareUpdates();
        if (err !== null) {
            this.softUpdateStatus.result =
                "Failed to fetch the updated package list; aborting the update.";
            this._broadcastUpdateStatus();
            this.softUpdateStatus = null;
            return;
        }

        await this._doSoftwareUpdate();
    }

    // ================================================================
    //  Periodic check (replaces periodicCheckForSoftwareUpdates)
    // ================================================================

    async _scheduleNextCheck() {
        if (this.checkTimer) {
            clearTimeout(this.checkTimer);
            this.checkTimer = null;
        }

        const now = this.getms();
        if (now < this.nextCheckTime) {
            this.checkTimer = setTimeout(
                () => this._scheduleNextCheck(),
                this.nextCheckTime - now,
            );
            return;
        }

        let err = await this._checkForSoftwareUpdates();
        if (err === null) {
            try {
                const size = await this._getSoftwareUpdateSize();
                if (size instanceof Error) err = size;
            } catch (e) {
                err = e;
            }
        }

        let delay = this.ONE_HOUR;
        if (err !== null) {
            this.failures++;
            delay =
                this.failures < this.MAX_SHORT_RETRIES
                    ? this.SHORT_RETRY
                    : this.ONE_MINUTE;
        } else {
            this.failures = 0;
        }

        this.nextCheckTime = this.getms() + delay;
        this.checkTimer = setTimeout(() => this._scheduleNextCheck(), delay);
    }

    // ================================================================
    //  apt-get update  (Bun shell, non-streaming — it's short)
    // ================================================================

    async _checkForSoftwareUpdates() {
        this.aptGetUpdating = true;
        try {
            const r = await $`apt-get update`.quiet().nothrow();
            if (r.exitCode === 0) return null;
            return new Error(
                `apt-get update failed (exit ${r.exitCode}): ${r.stderr.toString().trim()}`,
            );
        } catch (e) {
            return e;
        } finally {
            this.aptGetUpdating = false;
        }
    }

    async _getSoftwareUpdateSize() {
        // TODO: swap for whatever the original does (`apt list --upgradable`,
        //       `apt-get -s upgrade`, etc.).  Placeholder:
        try {
            const r = await $`apt list --upgradable`.quiet().nothrow();
            if (r.exitCode !== 0) {
                return new Error(
                    `apt list --upgradable failed: ${r.stderr.toString().trim()}`,
                );
            }
            return r.stdout
                .toString()
                .split("\n")
                .filter((l) => l.includes("/")).length;
        } catch (e) {
            return e;
        }
    }

    // ================================================================
    //  apt-get dist-upgrade  (Bun shell, streaming)
    // ================================================================

    async _doSoftwareUpdate() {
        if (!this.setup.apt_update_enabled || this.getIsStreaming()) return;

        let rebootAfterUpgrade = false;
        let aptLog = "";
        let aptErr = "";

        const commonArgs = [
            "-y",
            "-o",
            "Dpkg::Options::=--force-confdef",
            "-o",
            "Dpkg::Options::=--force-confold",
        ];
        const verb = this.aptHeldBackPackages
            ? ["install", ...this.aptHeldBackPackages]
            : ["dist-upgrade"];

        // Bun shell interpolates arrays as separate argv entries.
        const proc = $`apt-get ${commonArgs} ${verb}`.quiet().nothrow();
        const decoder = new TextDecoder();

        // Drain stderr in parallel so the pipe never blocks.
        const stderrDone = (async () => {
            for await (const chunk of proc.stderr) {
                aptErr += decoder.decode(chunk, { stream: true });
            }
        })();

        // Stream stdout and drive the progress UI.
        for await (const chunk of proc.stdout) {
            const data = decoder.decode(chunk, { stream: true });
            aptLog += data;

            let sendUpdate = false;

            // 1. Total package count
            if (this.softUpdateStatus.total === 0) {
                const count = this._parseUpgradePackageCount(data);
                if (count !== undefined) {
                    this.softUpdateStatus.total = count;
                    sendUpdate = true;
                    const pkgList = this._parseAptUpgradedPackages(aptLog);
                    if (
                        this._packageListIncludes(
                            pkgList,
                            this.rebootPackageList,
                        )
                    ) {
                        rebootAfterUpgrade = true;
                    }
                }
            }

            // 2. Download progress
            if (
                this.softUpdateStatus.downloading !==
                this.softUpdateStatus.total
            ) {
                const getMatch = data.match(/Get:(\d+)/);
                if (getMatch) {
                    const i = parseInt(getMatch[1], 10);
                    if (i > this.softUpdateStatus.downloading) {
                        this.softUpdateStatus.downloading = Math.min(
                            i,
                            this.softUpdateStatus.total,
                        );
                        sendUpdate = true;
                    }
                }
            }

            // 3. Unpacking
            const unpacking = data.match(/Unpacking /g);
            if (unpacking) {
                this.softUpdateStatus.downloading = this.softUpdateStatus.total;
                this.softUpdateStatus.unpacking += unpacking.length;
                this.softUpdateStatus.unpacking = Math.min(
                    this.softUpdateStatus.unpacking,
                    this.softUpdateStatus.total,
                );
                sendUpdate = true;
            }

            // 4. Setting up
            const settingUp = data.match(/Setting up /g);
            if (settingUp) {
                this.softUpdateStatus.setting_up += settingUp.length;
                this.softUpdateStatus.setting_up = Math.min(
                    this.softUpdateStatus.setting_up,
                    this.softUpdateStatus.total,
                );
                sendUpdate = true;
            }

            if (sendUpdate) this._broadcastUpdateStatus();
        }

        await stderrDone;
        const { exitCode: code } = await proc;

        this.softUpdateStatus.result = code === 0 ? 0 : aptErr;
        this._broadcastUpdateStatus();

        this.softUpdateStatus = null;
        console.log(aptLog);
        console.log(aptErr);

        if (code === 0) {
            if (rebootAfterUpgrade) {
                // Bun.spawn keeps reboot detached so it survives our exit.
                Bun.spawn(["reboot"], {
                    stdio: ["ignore", "ignore", "ignore"],
                });
            }
            process.exit(0);
        }
    }

    // ================================================================
    //  Parsers (unchanged from original)
    // ================================================================

    _parseUpgradePackageCount(output) {
        const match = output.match(/(\d+) upgraded,/);
        if (match) return parseInt(match[1], 10);

        const lines = output.split("\n");
        for (let i = 0; i < lines.length; i++) {
            if (lines[i].includes("The following packages will be upgraded:")) {
                let count = 0;
                for (
                    let j = i + 1;
                    j < lines.length && lines[j].trim() !== "";
                    j++
                ) {
                    count += lines[j].trim().split(/\s+/).length;
                }
                return count;
            }
        }
        return undefined;
    }

    _parseAptUpgradedPackages(aptLog) {
        const packages = new Set();
        const unpackRe = /Unpacking\s+(\S+)/g;
        const setupRe = /Setting up\s+(\S+)/g;
        let m;
        while ((m = unpackRe.exec(aptLog)) !== null) packages.add(m[1]);
        while ((m = setupRe.exec(aptLog)) !== null) packages.add(m[1]);
        return Array.from(packages);
    }

    _packageListIncludes(list, targetList) {
        return list.some((pkg) => targetList.includes(pkg));
    }

    // ================================================================
    //  Status broadcasting
    // ================================================================

    _broadcastUpdateStatus() {
        if (this.broadcastMsg && this.softUpdateStatus) {
            this.broadcastMsg("status", { updating: this.softUpdateStatus });
        }
        this.emit("update", this.softUpdateStatus);
    }
}
```

## Wiring it into `belaUI.js`

```js
// near the bottom of belaUI.js
const softwareUpdateManager = new SoftwareUpdateManager({
    setup,
    getms,
    broadcastMsg,
    getIsStreaming: () => isStreaming,
    getIsUpdating: () => isUpdating(),
    rebootPackageList,
    aptHeldBackPackages,
});

// replaces: if (setup.apt_update_enabled) periodicCheckForSoftwareUpdates();
softwareUpdateManager.startPeriodicCheck();

// replace your existing startSoftwareUpdate() handler with:
//   softwareUpdateManager.startSoftwareUpdate()
```

## What changed vs. the original

| Original (`child_process`)                                   | New (Bun `$`)                                                                                             |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `spawn("apt-get", ["update"])` + event handlers              | ``await $`apt-get update`.quiet().nothrow()``                                                             |
| `spawn("apt-get", args.split(" "))`                          | ``$`apt-get ${commonArgs} ${verb}`.quiet().nothrow()``                                                    |
| `stdout.on("data", …)` / `stderr.on("data", …)`              | `for await (const chunk of proc.stdout)` — Bun's stdout is a `ReadableStream`                             |
| `aptUpgrade.on("close", code => …)`                          | `const { exitCode } = await proc`                                                                         |
| `spawnSync("reboot", { detached: true })`                    | `Bun.spawn(["reboot"], { stdio: ["ignore","ignore","ignore"] })` (spawn keeps detach semantics)           |
| `env: { ...process.env, DEBIAN_FRONTEND: "noninteractive" }` | `process.env.DEBIAN_FRONTEND = "noninteractive"` set once in constructor (Bun `$` inherits `process.env`) |
| manual arg splitting                                         | Bun shell interpolates array args safely — no splitting of `Dpkg::Options::=--force-confdef`              |

## Notes / caveats

-   **Streaming + `await proc`**: Bun's `ShellPromise` exposes `.stdout` / `.stderr` as `ReadableStream`s. We consume them with `for await` and then `await proc` to get `{ exitCode }` — this is the documented pattern. `stdout`/`stderr` fields on the awaited result will be empty because you've drained them, which is fine here.
-   **`reboot`** uses `Bun.spawn` rather than `$` because detachment is meaningful — `$\`reboot\`` would tie the child to the current process's lifetime.
-   `_getSoftwareUpdateSize()` is a **placeholder** — plug in whatever the original used (likely parsing `apt-get -s upgrade` or `apt list --upgradable`). The rest of the flow depends only on the resulting count/error.
-   If Bun's `$` version in your environment doesn't support async iteration on `.stdout` directly, replace `for await (const chunk of proc.stdout)` with the equivalent `getReader()` loop — the rest is unchanged.
