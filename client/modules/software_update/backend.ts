/*
 * software_update module: apt-based system updates for the box.
 *
 * A thin BackendModule around the SoftwareUpdateManager (manager.ts): the
 * manager owns the periodic back-off, the streaming `dist-upgrade` progress
 * and the reboot detection; this file only exposes it over the RPC surface
 * (`update.*`), mirrors its state into the status fragment, and offers the
 * "Update now" dashboard action.
 *
 * Serves every role (no `roles` field) — any apt box can be updated. Opt-in:
 * the role lists it `optional-off` and `requireEnabled` keeps its methods
 * inert until the operator enables the module.
 */
import type {
    BackendModule,
    Emit,
    Params,
} from "../../../shared/contracts/backend_module";
import { t } from "../../../shared/i18n";
import { ApiError } from "../../../shared/params";
import type { ModuleCore } from "../../backend/module_core";
import { aptDelegates } from "./apt";
import log from "./log";
import { SoftwareUpdateManager } from "./manager";
import type { UpdateCheckResult } from "./types";

/** Core bag, bound at discovery and re-filled at start (a module never imports the core). */
let core: ModuleCore;
/** Push channel, available from start on (the `update.progress` event). */
let emit: Emit | undefined;
/** The live manager (rebuilt every start so it sees a fresh `emit` + slice). */
let manager: SoftwareUpdateManager | null = null;

/** This module's settings slice (auto-updates toggle). */
function slice(): { auto?: boolean } | undefined {
    return core.state.settings.modules?.software_update as
        | { auto?: boolean }
        | undefined;
}

/** Auto-updates on, by default, once the module is enabled. */
function autoEnabled(): boolean {
    return slice()?.auto !== false;
}

/** Build a fresh manager bound to the real apt/OS delegates. */
function buildManager(): SoftwareUpdateManager {
    const m = new SoftwareUpdateManager({
        auto: autoEnabled(),
        delegates: aptDelegates((msg) =>
            core.logEvent("info", "software_update", msg),
        ),
        isStreaming: () => false,
        onProgress: (progress) => emit?.("update.progress", progress),
    });
    manager = m;
    return m;
}

const registration: BackendModule<ModuleCore> = {
    kind: "device",
    id: "software_update",
    title: "Software Update",
    titleKey: "update.title",
    configDefaults: { auto: true },
    requireEnabled: true,
    methods: ["update.status", "update.check", "update.start"],
    events: ["update.progress"],
    log,
    bind(c) {
        core = c;
    },
    async start(ctx) {
        core = ctx.core;
        emit = ctx.emit;
        buildManager();
        manager?.startPeriodicCheck();
    },
    async stop() {
        manager?.stopPeriodicCheck();
        manager = null;
        emit = undefined;
    },
    async dispatch(method: string, _params: Params) {
        if (manager === null)
            throw new ApiError("update module not running", 409);
        switch (method) {
            case "update.status":
                return manager.status();
            case "update.check": {
                const err = await manager.checkForSoftwareUpdates();
                if (err === null) manager.failures = 0;
                return {
                    ok: err === null,
                    available: manager.available,
                    lastCheck: manager.lastCheck,
                    error: err,
                } satisfies UpdateCheckResult;
            }
            case "update.start": {
                if (manager.status().updating)
                    throw new ApiError(t("update.already_running"), 409);
                // The update runs in the background; progress streams on
                // `update.progress`. Never awaited here (it takes minutes).
                void manager.startSoftwareUpdate();
                return { started: true };
            }
            default:
                throw new ApiError(`unknown method ${method}`, 404);
        }
    },
    async status() {
        if (manager === null)
            return {
                software_update: { auto: autoEnabled(), updating: false },
            };
        const s = manager.status();
        return {
            software_update: {
                auto: s.auto,
                updating: s.updating,
                available: s.available,
                lastResult: s.lastResult,
            },
        };
    },
    dashboardActions: [
        {
            id: "run",
            label: "act.update.run",
            icon: "↑",
            method: "update.start",
            confirm: true,
        },
    ],
    async checkDependencies() {
        const out = await core.run("which", ["apt-get"], true);
        if (!out.trim()) return { ok: false, messageKey: "update.deps_no_apt" };
        return { ok: true };
    },
};

export default registration;
