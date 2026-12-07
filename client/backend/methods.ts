/*
 * WebSocket API methods and request dispatch. Transport-agnostic: the local server
 * (api.ts) and the remote control link (remote.ts) both pass raw frames to handleRequest().
 *
 * Client → server (request):
 *   { "id": 1, "method": "modems.toggle", "params": { "iface": "wwan0" } }
 *
 * Server → client (response to a request, `id` echoed back):
 *   { "type": "response", "id": 1, "method": "modems.toggle", "ok": true,  "result": { ... } }
 *   { "type": "response", "id": 1, "method": "modems.toggle", "ok": false, "error": "...", "code": 404 }
 *
 * Server → client (push, sent on connect and whenever state changes; see push.ts):
 *   { "type": "event", "event": "status", "data": { ...same as `status` result... } }
 *   { "type": "event", "event": "log", "data": { "reset"?: true, "entries": [LogEntry, ...] } }
 *   { "type": "event", "event": "<module event>", "data": {...}, "module": "<id>" }
 *
 * Core methods:
 *   status, log.list, log.clear
 *   setup.get, setup.install {role}, setup.complete {...wizard answers}
 *       (only while the device has no config file)
 *   setup.geolocate — suggested timezone/country from IP geolocation
 *   settings.get, settings.update {hostname?, role?, color?, remoteUrl?, remoteToken?, language?}
 *       (switching `role` also uninstalls / installs the host rules at runtime)
 *   modules.list, modules.info, modules.enable {id}, modules.disable {id},
 *       (enabling / disabling also installs / uninstalls the module's host rules)
 *   modules.configure {id, config}
 *   autostart.set {enabled}   resume the last run when the service starts
 *
 * Every other method belongs to a module (modules/<id>/backend.ts `methods`)
 * and is routed to its `dispatch` — which validates the parameters itself.
 * A module's methods are rejected with 409 outside the roles it serves (and,
 * when it says so, while it is disabled). Methods that change something are
 * recorded in the event log (success or failure); their responses carry
 * `"logged": true` so clients do not log them a second time.
 */

import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { hostname } from "node:os";
import type { Params } from "../../shared/contracts/backend_module";
import type { RoleDefinition } from "../../shared/contracts/roles";
import { LANGUAGES, setCurrentLanguage, t } from "../../shared/i18n";
import { isLoggedMethod, methodLog } from "../../shared/log_messages";
import { logger } from "../../shared/logger";
import {
    ApiError,
    checkColor,
    checkHostname,
    checkPassword,
    checkRemoteUrl,
    checkUsername,
    oneOf,
    optionalSettingString,
    requireBoolean,
    requireString,
} from "../../shared/params";
import { installModuleRoot } from "../../shared/paths";
import { registeredRoleIds, roleDefinitions } from "../../shared/registry";
import { errorMessage, isPlainObject, textOf } from "../../shared/util";
import { DEFAULT_COLOR, type Role } from "../../shared/validate";
import { autoInstallRole } from "../install/auto_install";
import { installDepsRequested } from "../install/cli";
import { isRoot } from "../install/host";
import { installPlan, uninstallRole } from "../install/installer";
import { buildPlan } from "../install/plan";
import { realProviderBundle } from "../install/providers";
import { loadState as loadInstallState } from "../install/state";
import { switchRole } from "../install/switch";
import { authEnabled, hashPassword } from "./auth";
import { setAutostart } from "./autostart";
import { CONFIG_FILE } from "./config";
import { clearLog, logEntries, logEvent } from "./eventlog";
import { geolocate as geolocateDevice } from "./geolocate";
import {
    callModule,
    configureModule,
    effectiveRole,
    finishSetup,
    isRequiredModule,
    methodAllowed,
    methodOwner,
    moduleById,
    moduleInfos,
    moduleSettings,
    moduleSetupInfo,
    moduleStatuses,
    optionalModuleInfo,
    resetModulesForRole,
    restartModule,
    safeModules,
    seedOptionalModules,
    setModuleEnabled,
    setupModules,
    validateModuleConfig,
} from "./modules";
import { provisionDevice } from "./provision";
import { applyRemoteSettings } from "./remote";
import {
    type DeviceSettings,
    saveState,
    setupRequired,
    state,
    uiLanguage,
} from "./state";

type Method = (params: Params) => Promise<object> | object;

/** The `status` payload: the core fields plus every applicable module's fragment. */
export async function buildStatus(): Promise<Record<string, unknown>> {
    const fragments = await moduleStatuses();
    return {
        role: effectiveRole(),
        setupRequired,
        auth: authEnabled,
        ...fragments,
        state: { ...(fragments.state as object), autostart: !!state.autostart },
        modules: safeModules(),
    };
}

/**
 * The IANA zone the host currently runs in (empty when unknown).
 * Prefills the setup wizard's timezone select so keeping it is the
 * default; read once, when the backend starts.
 */
const systemTimezone = (): string => {
    const env = process.env.TZ?.trim();
    if (env && /^[\w+-]+\/[\w+-]+$/.test(env)) return env;
    // /etc/localtime is usually a symlink into /usr/share/zoneinfo.
    try {
        const real = realpathSync("/etc/localtime");
        const idx = real.indexOf("/usr/share/zoneinfo/");
        if (idx !== -1) return real.slice(idx + "/usr/share/zoneinfo/".length);
    } catch {
        /* no localtime — leave empty */
    }
    return "";
};

const settingsView = () => {
    const s = state.settings;
    return {
        uuid: s.uuid ?? "",
        hostname: s.hostname ?? "",
        role: s.role ?? "",
        remoteUrl: s.remoteUrl ?? "",
        hasRemoteToken: !!s.remoteToken,
        color: s.color ?? DEFAULT_COLOR,
        language: uiLanguage(),
        ...moduleSettings(),
        roleDefinitions: roleDefinitions().filter(
            (role) => role.setupSelectable !== false,
        ),
    };
};

/** [field, label] pairs for the settings re-registered & logged on change. */
const settingFields: ReadonlyArray<
    readonly [key: keyof DeviceSettings, label: string]
> = [
    ["hostname", "name"],
    ["role", "role"],
    ["remoteUrl", "remote URL"],
    ["remoteToken", "remote token"],
    ["color", "color"],
];

/** The device config the install providers template against (missing → {}). */
async function loadDeviceConfig(): Promise<Record<string, unknown>> {
    try {
        const data: unknown = await Bun.file(CONFIG_FILE).json();
        if (typeof data === "object" && data !== null)
            return data as Record<string, unknown>;
    } catch {
        /* no config yet */
    }
    return {};
}

/**
 * Apply the role's host rules (systemd units, firewall, dependencies, …) and
 * stream the install log to the UI as `log` events (section "Install"). The
 * wizard's install step awaits it — the response only lands when the install
 * finishes (it can take minutes). `missing` is the no-op signal: when the
 * role has no modules to install, nothing ran at all.
 */
async function runRoleInstall(role: Role): Promise<{
    installed: boolean;
    missing: string[];
    skipped?: "skip" | "not-root";
}> {
    logEvent("info", "Install", t("log.install_started", { role }));
    const cfg = await loadDeviceConfig();
    const res = await autoInstallRole(role, {
        providers: realProviderBundle(),
        cfg,
        moduleRoot: installModuleRoot(),
        // Honor the `--install-deps` the process was started with (the device
        // service passes it), so missing packages are apt-installed here too.
        installDeps: installDepsRequested(),
        // Stream each step's lines the moment it finishes — a live log,
        // not a dump at the end of the module.
        onStep: (_module, _step, lines) =>
            lines.forEach((line) => logEvent("info", "Install", line)),
    });
    if (res.error !== undefined) {
        logEvent(
            "error",
            "Install",
            t("log.install_failed", { role, error: errorMessage(res.error) }),
        );
        return { installed: false, missing: res.missing };
    }
    if (res.missing.length === 0) {
        logEvent("info", "Install", t("log.install_up_to_date", { role }));
        return { installed: false, missing: [] };
    }
    if (res.skipped === "not-root") {
        logEvent(
            "warn",
            "Install",
            t("log.install_skipped_not_root", { role }),
        );
        return { installed: false, missing: res.missing, skipped: "not-root" };
    }
    if (res.installed)
        logEvent("info", "Install", t("log.install_done", { role }));
    return {
        installed: res.installed,
        missing: res.missing,
        skipped: res.skipped,
    };
}

/** Wizard install step: apply the picked role's rules now; the step follows
 * the streamed log and awaits the response. Only while the wizard is open. */
async function setupInstall(p: Params): Promise<object> {
    if (!setupRequired)
        throw new ApiError("Setup has already been completed", 409);
    const role = oneOf(requireString(p, "role"), "role", registeredRoleIds());
    return runRoleInstall(role);
}

const roleDefOf = (id: string): RoleDefinition => {
    const def = roleDefinitions().find((r) => r.id === id);
    if (!def) throw new Error(`unknown role: ${id}`);
    return def;
};

/**
 * Host-side role switch from the settings page: uninstall what the old role
 * added that the new one doesn't share, install the new role's remaining
 * pieces (the module-for-module diff of `switchRole`). Like the wizard's
 * install step it is awaited — it can take minutes — and streams its lines to
 * the `Install` log section. A failure here does not fail the settings update:
 * the new settings are already saved, so the error only lands in the log.
 */
async function runRoleSwitch(
    oldRole: string | null,
    newRole: Role,
): Promise<void> {
    if (!isRoot()) {
        logEvent(
            "warn",
            "Install",
            t("log.install_skipped_not_root", { role: newRole }),
        );
        return;
    }
    const started = oldRole
        ? t("log.role_switch_started", { old: oldRole, new: newRole })
        : t("log.install_started", { role: newRole });
    logEvent("info", "Install", started);
    try {
        await switchRole(oldRole, newRole, roleDefOf(newRole), {
            providers: realProviderBundle(),
            cfg: await loadDeviceConfig(),
            moduleRoot: installModuleRoot(),
            oldRoleDef: oldRole ? roleDefOf(oldRole) : undefined,
            // Same as the wizard install: honor the process's `--install-deps`
            // so a role whose packages are missing (e.g. ctrlink_relay needs
            // `conntrack`) is apt-installed instead of failing.
            installDeps: installDepsRequested(),
            // Stream each step's lines the moment it finishes — a live log.
            onStep: (_module, _step, lines) => {
                for (const line of lines) logEvent("info", "Install", line);
            },
        });
        logEvent(
            "info",
            "Install",
            oldRole
                ? t("log.role_switch_done", { old: oldRole, new: newRole })
                : t("log.install_done", { role: newRole }),
        );
    } catch (err) {
        logEvent(
            "error",
            "Install",
            oldRole
                ? t("log.role_switch_failed", {
                      old: oldRole,
                      new: newRole,
                      error: errorMessage(err),
                  })
                : t("log.install_failed", {
                      role: newRole,
                      error: errorMessage(err),
                  }),
        );
    }
}

/**
 * Host rules follow a module's enabled switch: enabling runs that module's
 * install rules, disabling removes them — the same steps the role install /
 * uninstall drive, scoped to one module. No-ops when the module has no
 * install spec for the device's role or its rules are already in the wanted
 * state. Like `runRoleSwitch` it needs root and streams to the `Install` log
 * section; a failure only lands in the log — the toggle itself is saved.
 */
async function runModuleRules(
    moduleId: string,
    action: "install" | "uninstall",
): Promise<void> {
    const roleId = state.settings.role ?? effectiveRole();
    if (roleId === undefined) return; // no role selected yet — nothing installed
    if (!isRoot()) {
        logEvent(
            "warn",
            "Install",
            t("log.install_skipped_not_root", { role: roleId }),
        );
        return;
    }
    try {
        const cfg = await loadDeviceConfig();
        const full = await buildPlan(roleDefOf(roleId), cfg, {
            moduleRoot: installModuleRoot(),
        });
        // Scope the plan to this module (drops the role-wide `__role__` entry).
        const single = {
            ...full,
            ordered: full.ordered.filter((m) => m.name === moduleId),
        };
        if (single.ordered.length === 0) return; // no install rules for this role
        const recorded = (await loadInstallState(roleId)).modules[moduleId];
        if (
            action === "install"
                ? recorded !== undefined
                : recorded === undefined
        )
            return; // already in the wanted state
        logEvent(
            "info",
            "Install",
            t(
                action === "install"
                    ? "log.module_install_started"
                    : "log.module_uninstall_started",
                { module: moduleId },
            ),
        );
        const opts = {
            providers: realProviderBundle(),
            cfg,
            moduleRoot: installModuleRoot(),
            // Same as the role install: honor the process's `--install-deps`.
            installDeps: installDepsRequested(),
            // Stream each step's lines the moment it finishes — a live log.
            onStep: (_module: string, _step: string, lines: string[]) => {
                for (const line of lines) logEvent("info", "Install", line);
            },
        };
        if (action === "install") await installPlan(single, opts);
        else await uninstallRole(roleId, single, opts);
        logEvent(
            "info",
            "Install",
            t(
                action === "install"
                    ? "log.module_install_done"
                    : "log.module_uninstall_done",
                { module: moduleId },
            ),
        );
    } catch (err) {
        logEvent(
            "error",
            "Install",
            t(
                action === "install"
                    ? "log.module_install_failed"
                    : "log.module_uninstall_failed",
                { module: moduleId, error: errorMessage(err) },
            ),
        );
    }
}

/** First-run wizard: validate all fields, write the initial state and bring the role up. */
async function setupComplete(p: Params): Promise<object> {
    if (!setupRequired)
        throw new ApiError("Setup has already been completed", 409);
    const language =
        p.language === undefined
            ? "en"
            : oneOf(p.language, "language", LANGUAGES);
    const role = oneOf(requireString(p, "role"), "role", registeredRoleIds());
    const hostname = checkHostname(requireString(p, "hostname").trim())!;
    const username = checkUsername(requireString(p, "username").trim())!;
    const password = checkPassword(requireString(p, "password"));
    if (password === undefined) throw new ApiError("password is required");
    const pwd: string = password;
    const color = checkColor(requireString(p, "color"));
    const remoteUrl = checkRemoteUrl(
        optionalSettingString(p, "remoteUrl", undefined),
    );
    const remoteToken = optionalSettingString(p, "remoteToken", undefined);
    // Optional modules the wizard selected: id → config. Validated now (a
    // rejection here leaves the device untouched); applied after finishSetup.
    const optionalModules =
        p.optionalModules &&
        typeof p.optionalModules === "object" &&
        !Array.isArray(p.optionalModules)
            ? (p.optionalModules as Record<string, unknown>)
            : {};
    for (const [id, raw] of Object.entries(optionalModules)) {
        const mod = moduleById(id);
        if (!mod || mod.kind !== "device")
            throw new ApiError(`Unknown module: ${id}`);
        const config = isPlainObject(raw) ? raw : {};
        validateModuleConfig(mod, config);
    }
    const timezone = optionalSettingString(p, "timezone", undefined);
    const applyModules = await setupModules(p, role);

    // Everything is valid: apply
    await applyModules();
    state.autostart = p.autostart === true;
    // The uuid is auto-assigned from the start and never changes afterwards.
    state.settings = {
        ...state.settings,
        uuid: state.settings.uuid ?? randomUUID(),
        hostname,
        role,
        username,
        passwordHash: hashPassword(password),
        color,
        remoteUrl,
        remoteToken,
        language,
    };
    setCurrentLanguage(language);
    await finishSetup(role);
    await seedOptionalModules(role, optionalModules);
    // Host-side pieces the web wizard replaces in the first-login console:
    // the system user with passwordless sudo, the hostname and the timezone.
    const prov = await provisionDevice({
        username,
        password: pwd,
        hostname,
        timezone,
    });
    if (prov.skipped)
        logEvent("warn", "Setup", t("log.setup_provision_ski…root"));
    for (const warning of prov.warnings) logEvent("warn", "Setup", warning);
    if (prov.user)
        logEvent(
            "info",
            "Setup",
            t("log.setup_provision_user", { user: prov.user }),
        );
    if (remoteUrl) applyRemoteSettings(remoteUrl, remoteToken);
    // The wizard's install step already applied the role's host rules.
    return { completed: true, restartRequired: true };
}

/** Partial update of the persisted settings; the device uuid is immutable. */
async function updateSettings(p: Params): Promise<object> {
    const current = state.settings;
    if (p.uuid !== undefined && p.uuid !== current.uuid)
        throw new ApiError("The device uuid can't be changed");
    const hostname = checkHostname(
        optionalSettingString(p, "hostname", current.hostname),
    );
    const roleValue = optionalSettingString(p, "role", current.role);
    const role =
        roleValue === undefined
            ? undefined
            : oneOf(roleValue, "role", registeredRoleIds());
    const remoteUrl = checkRemoteUrl(
        optionalSettingString(p, "remoteUrl", current.remoteUrl),
    );
    if (p.remoteToken !== undefined && typeof p.remoteToken !== "string")
        throw new ApiError("remoteToken must be a string");
    const remoteToken =
        p.remoteToken === undefined
            ? current.remoteToken
            : p.remoteToken.trim() || undefined;
    const color = checkColor(optionalSettingString(p, "color", current.color));
    const language =
        p.language === undefined
            ? uiLanguage()
            : oneOf(p.language, "language", LANGUAGES);
    const next: DeviceSettings = {
        ...current,
        hostname,
        role,
        remoteUrl,
        remoteToken,
        color,
        language,
    };
    // Labels of the settings that moved from their saved value. A non-empty
    // list means the box must re-register with the control server (new
    // name / dot color / endpoint); an empty remote url stops the link.
    const changed = settingFields
        .filter(([key]) => current[key] !== next[key])
        .map(([, label]) => label);

    state.settings = next;
    setCurrentLanguage(language);
    // A role switch rewrites the module config for the new role: required
    // modules are turned on and modules the role no longer lists are removed
    // (the device restarts afterwards and starts the new role's set).
    if (role !== undefined && role !== (current.role ?? ""))
        resetModulesForRole(role);
    await saveState();
    if (changed.length > 0) applyRemoteSettings(remoteUrl ?? "", remoteToken);
    logEvent(
        "info",
        "Settings",
        changed.length > 0
            ? t("log.settings_saved_fields", { fields: changed.join(", ") })
            : t("mlog.done.settings_saved"),
    );
    // The host rules follow the role too: uninstall what the old role added
    // and install the new role's pieces now — not only in the setup wizard.
    if (role !== undefined && role !== (current.role ?? ""))
        await runRoleSwitch(current.role || null, role);
    return { settings: settingsView(), restartRequired: true };
}

const requireModule = (p: Params) => {
    const id = requireString(p, "id");
    const mod = moduleById(id);
    if (!mod || mod.kind !== "device")
        throw new ApiError(`Unknown module: ${id}`);
    return mod;
};

const CORE_METHODS: Record<string, Method> = {
    status: buildStatus,
    "log.list": () => ({ entries: logEntries() }),
    "log.clear": () => {
        clearLog();
        return { cleared: true };
    },
    "setup.get": async () => ({
        required: setupRequired,
        // Prefill the wizard's device-name field with the system hostname.
        hostname: state.settings.hostname || (setupRequired ? hostname() : ""),
        // and timezone, so the wizard offers them as the defaults.
        timezone: systemTimezone(),
        color: state.settings.color ?? DEFAULT_COLOR,
        language: uiLanguage(),
        ...(await moduleSetupInfo()),
        // The wizard's optional-module step: role → its selectable modules + fields.
        optionalModuleInfo: optionalModuleInfo(),
        roleDefinitions: roleDefinitions().filter(
            (role) => role.setupSelectable !== false,
        ),
    }),
    "setup.install": setupInstall,
    "setup.complete": setupComplete,
    /** Suggested timezone/country from IP geolocation (prefills the wizard). */
    "setup.geolocate": async () => ({ geo: await geolocateDevice() }),
    "settings.get": () => ({ settings: settingsView(), restartRequired: true }),
    "settings.update": updateSettings,
    "modules.list": () => ({ modules: safeModules() }),
    /** The web UI's Modules panel: role rows + fields + dependency preflight. */
    "modules.info": async () => ({ modules: await moduleInfos() }),
    "modules.enable": async (p) => {
        const mod = requireModule(p);
        setModuleEnabled(mod, true);
        await saveState();
        // The module's host rules go on before it starts.
        await runModuleRules(mod.id, "install");
        void restartModule(mod);
        return { ok: true, modules: safeModules() };
    },
    "modules.disable": async (p) => {
        const mod = requireModule(p);
        if (isRequiredModule(mod.id))
            throw new ApiError("Required module cannot be disabled", 400);
        setModuleEnabled(mod, false);
        await saveState();
        // Stop the module before its host rules come off.
        await restartModule(mod);
        await runModuleRules(mod.id, "uninstall");
        return { ok: true, modules: safeModules() };
    },
    "modules.configure": async (p) => {
        const mod = requireModule(p);
        const config =
            p.config && typeof p.config === "object" && !Array.isArray(p.config)
                ? (p.config as Params)
                : {};
        // Validate BEFORE mutating anything: a 400 must leave the slice on
        // disk untouched.
        validateModuleConfig(mod, config);
        configureModule(mod, config);
        await saveState();
        void restartModule(mod);
        return { ok: true, modules: safeModules() };
    },
    "autostart.set": async (p) => {
        await setAutostart(requireBoolean(p, "enabled"));
        return { autostart: !!state.autostart };
    },
};

// ----------------------------------------------------------------------
// Dispatch
// ----------------------------------------------------------------------
/** Dispatch one request message; returns the serialized response. */
export async function handleRequest(
    raw: string | Buffer | ArrayBuffer | Uint8Array,
): Promise<string> {
    let id: unknown = null;
    let method = "";
    let logged = false;
    try {
        let msg: unknown;
        try {
            msg = JSON.parse(textOf(raw));
        } catch {
            throw new ApiError("Invalid JSON");
        }
        if (!msg || typeof msg !== "object" || Array.isArray(msg))
            throw new ApiError("Message must be a JSON object");
        const req = msg as { id?: unknown; method?: unknown; params?: unknown };
        id = req.id ?? null;
        if (typeof req.method !== "string")
            throw new ApiError("method is required");
        method = req.method;

        const core = Object.hasOwn(CORE_METHODS, method)
            ? CORE_METHODS[method]
            : undefined;
        const owner = core ? undefined : methodOwner(method);
        if (!core && !owner)
            throw new ApiError(`Unknown method: ${method}`, 404);
        if (!methodAllowed(method))
            throw new ApiError(
                `${method} is not available on ${effectiveRole()} devices`,
                409,
            );

        const params: Params =
            req.params &&
            typeof req.params === "object" &&
            !Array.isArray(req.params)
                ? (req.params as Params)
                : {};
        logged = isLoggedMethod(method);
        const result = core
            ? await core(params)
            : await callModule(method, params);
        if (logged) {
            const { section, done } = methodLog(method);
            logEvent("info", section, done(params));
        }
        return JSON.stringify({
            type: "response",
            id,
            method,
            ok: true,
            result,
            ...(logged ? { logged } : {}),
        });
    } catch (err: unknown) {
        const code = err instanceof ApiError ? err.code : 500;
        if (code >= 500)
            logger.error({ err, method: method ?? "?" }, "API error");
        if (logged) {
            const { section, action } = methodLog(method);
            logEvent(
                "error",
                section,
                t("mlog.failed", { action, reason: errorMessage(err) }),
            );
        }
        return JSON.stringify({
            type: "response",
            id,
            method,
            ok: false,
            error: errorMessage(err),
            code,
            ...(logged ? { logged } : {}),
        });
    }
}
