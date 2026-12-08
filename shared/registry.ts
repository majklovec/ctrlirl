/**
 * Backend module registry — discovery only, no device-process dependencies.
 *
 * Every modules/<id>/backend.ts default-exports a BackendModule registration
 * (shared/contracts/backend_module.ts). Discovery has two modes:
 *
 *  - unbundled (bun server/main.ts, bun test): a runtime directory
 *    scan anchored on import.meta.url — adding a module needs no edit here.
 *  - compiled binaries (bun build --compile): the build-time manifest
 *    generated/modules.backend.ts (scripts/gen_modules.ts); a compiled process
 *    cannot readdir (import.meta.url lives in Bun's virtual /$bunfs mount).
 *
 * Malformed registrations are rejected at load with the module id in the
 * message. Both processes share this file: the device lifecycle
 * (client/backend/modules.ts) drives start/stop/dispatch, the control server
 * uses the widget hubs, pages and widget declarations.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type {
    BackendModule,
    ChannelHub,
    DashboardAction,
    DashboardActionEntry,
    ModulePage,
    ModuleWidget,
    WidgetConfigContext,
} from "./contracts/backend_module";
import type { Role, RoleDefinition } from "./contracts/roles";
import type {
    ServerDashboard,
    Status,
    WidgetConfigField,
} from "./contracts/wire";
import { registerLogWording } from "./log_messages";
import { appPath, MODULE_ROOTS, ROLE_ROOT } from "./paths";
import { roleServesModule } from "./roles";
import { isCompiledBinary } from "./util";

export type {
    BackendModule,
    DashboardAction,
    DashboardActionEntry,
    DashboardActions,
} from "./contracts/backend_module";

/**
 * Deterministic order: topological over declared `dependencies` (a module comes
 * after the modules it depends on), ties broken by id. Unknown dependency ids
 * and cycles throw at load.
 */
function resolveOrder(mods: BackendModule[]): BackendModule[] {
    const byId = new Map(mods.map((m) => [m.id, m]));
    const order: BackendModule[] = [];
    const done = new Set<string>();
    const onStack = new Set<string>();
    const visit = (mod: BackendModule): void => {
        if (done.has(mod.id)) return;
        if (onStack.has(mod.id))
            throw new Error(`module dependency cycle at ${mod.id}`);
        onStack.add(mod.id);
        for (const dep of mod.dependencies ?? []) {
            const target = byId.get(dep);
            if (!target)
                throw new Error(
                    `module ${mod.id} depends on unknown module ${dep}`,
                );
            visit(target);
        }
        onStack.delete(mod.id);
        done.add(mod.id);
        order.push(mod);
    };
    for (const mod of [...mods].sort((a, b) => a.id.localeCompare(b.id)))
        visit(mod);
    return order;
}

const isStringArray = (v: unknown): v is string[] =>
    Array.isArray(v) && v.every((x) => typeof x === "string");

function validate(mod: unknown, file: string): asserts mod is BackendModule {
    if (typeof mod !== "object" || mod === null)
        throw new Error(`module registration in ${file} is not an object`);
    const m = mod as Record<string, unknown>;
    const id = typeof m.id === "string" ? m.id : null;
    if (m.kind !== "device" && m.kind !== "widget")
        throw new Error(
            `module ${id ?? file}: kind must be "device" or "widget"`,
        );
    if (!id || typeof m.title !== "string")
        throw new Error(
            `module registration in ${file} needs a string id and title`,
        );
    const fn = (name: string, required = false) => {
        if (m[name] === undefined ? required : typeof m[name] !== "function")
            throw new Error(`module ${id}: ${name} must be a method`);
    };
    const strings = (name: string, required = false) => {
        if (m[name] === undefined ? required : !isStringArray(m[name]))
            throw new Error(`module ${id}: ${name} must be a string array`);
    };
    if (m.kind === "device") {
        fn("start", true);
        fn("stop", true);
        fn("dispatch", true);
        strings("methods", true);
        strings("events", true);
    }
    for (const name of [
        "bind",
        "resume",
        "status",
        "settings",
        "setupInfo",
        "setup",
        "configure",
        "controlRoutes",
    ])
        fn(name);
    strings("dependencies");
    strings("legacyConfigKeys");
    strings("secretFields");
    if (m.services !== undefined && m.services !== null) {
        const svc = m.services as Record<string, unknown>;
        if (svc.consumes !== undefined && !isStringArray(svc.consumes))
            throw new Error(
                `module ${id}: services.consumes must be a string array`,
            );
    }
    if (m.pages !== undefined) {
        if (
            !Array.isArray(m.pages) ||
            m.pages.some(
                (p) =>
                    !(p instanceof Object) ||
                    !((p as ModulePage).match instanceof RegExp) ||
                    typeof (p as ModulePage).page !== "string",
            )
        )
            throw new Error(
                `module ${id}: pages must be { match: RegExp, page }[]`,
            );
    }
    if (m.dashboardActions !== undefined) {
        // A function of the live status can't be validated until it runs; its
        // entries are validated at publish time in `dashboardActionsFor`.
        if (typeof m.dashboardActions === "function") return;
        const methods = new Set(isStringArray(m.methods) ? m.methods : []);
        if (!Array.isArray(m.dashboardActions))
            throw new Error(
                `module ${id}: dashboardActions must be an array (or a function of status)`,
            );
        const seen = new Set<string>();
        for (const a of m.dashboardActions as DashboardAction[]) {
            if (
                !(a instanceof Object) ||
                typeof a.id !== "string" ||
                !a.id ||
                typeof a.label !== "string" ||
                typeof a.method !== "string"
            )
                throw new Error(
                    `module ${id}: dashboardActions entries need string id, label and method`,
                );
            if (seen.has(a.id))
                throw new Error(
                    `module ${id}: duplicate dashboard action ${a.id}`,
                );
            seen.add(a.id);
            if (!methods.has(a.method))
                throw new Error(
                    `module ${id}: dashboard action ${a.id} fires ${a.method}, which is not one of the module's methods`,
                );
        }
    }
}

function acceptRegistration(mod: unknown, file: string): BackendModule {
    try {
        validate(mod, file);
    } catch (err) {
        throw new Error(
            `rejecting module backend ${file}: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return mod;
}

async function discover(): Promise<Map<string, BackendModule>> {
    const found = new Map<string, BackendModule>();
    const add = (mod: BackendModule) => {
        if (found.has(mod.id)) throw new Error(`duplicate module id ${mod.id}`);
        found.set(mod.id, mod);
    };
    if (isCompiledBinary()) {
        let manifest: unknown[];
        try {
            manifest = (
                (await import("../generated/modules.backend")) as {
                    default: unknown[];
                }
            ).default;
        } catch (err) {
            throw new Error(
                `compiled binary is missing the backend module manifest (generated/modules.backend.ts) — run \`bun run gen:modules\` before building: ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
        }
        for (const entry of manifest)
            add(
                acceptRegistration(
                    entry,
                    `modules/${(entry as BackendModule).id}/backend.ts`,
                ),
            );
        return found;
    }
    for (const root of MODULE_ROOTS)
        for (const entry of readdirSync(appPath(root)).sort()) {
            const backendPath = join(appPath(root), entry, "backend.ts");
            if (!existsSync(backendPath)) continue;
            const file = `${root}/${entry}/backend.ts`;
            let ns: { default?: unknown };
            try {
                ns = (await import(backendPath)) as { default?: unknown };
            } catch (err) {
                throw new Error(
                    `failed to load module backend ${file}: ${err instanceof Error ? err.message : String(err)}`,
                );
            }
            if (ns.default === undefined)
                throw new Error(`module backend ${file} has no default export`);
            add(acceptRegistration(ns.default, file));
        }
    return found;
}

/** Every registered module in start order (topological, id-tie-broken). */
export const ALL_MODULES: readonly BackendModule[] = resolveOrder([
    ...(await discover()).values(),
]);

for (const mod of ALL_MODULES) if (mod.log) registerLogWording(mod.log);

// ---------------------------------------------------------------------------
// Roles — discovered from client/roles/<id>/role.json (ROLE_ROOT), the same two
// ways modules are discovered. A role owns the knowledge of which modules run
// on it and which capabilities they consume/register; modules never name a
// role.
// ---------------------------------------------------------------------------

const sorted = (names: readonly string[]): string[] =>
    [...names].sort((a, b) => a.localeCompare(b));

const roleModuleMap = new Map(ALL_MODULES.map((m) => [m.id, m]));
const roleIds = new Set<string>();
const ROLE_DEFINITIONS: RoleDefinition[] = [];

/** Validate one role definition against the module registrations. */
function validateRole(definition: RoleDefinition): void {
    const { id } = definition;
    const requires = definition.requires;
    if (requires === undefined || requires === null)
        throw new Error(`role ${id}: requires { modules, capabilities }`);
    if (
        !Array.isArray(requires.modules) ||
        requires.modules.length === 0 ||
        !requires.modules.every(
            (m) =>
                typeof m === "object" &&
                m !== null &&
                typeof m.name === "string" &&
                (m.enabled === "on" ||
                    m.enabled === "optional-on" ||
                    m.enabled === "optional-off"),
        )
    )
        throw new Error(
            `role ${id}: requires.modules must be a non-empty array of { name, enabled: "on" | "optional-on" | "optional-off" }`,
        );
    if (!isStringArray(requires.capabilities))
        throw new Error(`role ${id}: requires.capabilities must be a string array`);
    const provides = definition.provides;
    if (provides === undefined || provides === null || !isStringArray(provides.capabilities))
        throw new Error(`role ${id}: provides.capabilities must be a string array`);

    const seen = new Set<string>();
    for (const m of requires.modules) {
        if (seen.has(m.name))
            throw new Error(`role ${id}: module ${m.name} is listed twice`);
        seen.add(m.name);
    }
    const modules = requires.modules.map((m) => m.name);
    for (const moduleId of modules) {
        const mod = roleModuleMap.get(moduleId);
        if (mod === undefined)
            throw new Error(`role ${id}: requires unknown module ${moduleId}`);
        if (mod.kind !== "device")
            throw new Error(`role ${id}: module ${moduleId} is not a device module`);
    }

    const setEquals = (
        declared: readonly string[],
        computed: readonly string[],
        what: string,
    ): void => {
        const want = sorted([...new Set(declared)]);
        const got = sorted([...new Set(computed)]);
        if (JSON.stringify(want) !== JSON.stringify(got))
            throw new Error(
                `role ${id}: ${what} must list exactly [${want.join(", ")}] (got [${declared.join(", ")}])`,
            );
    };
    setEquals(
        requires.capabilities,
        modules.flatMap((id) => roleModuleMap.get(id)!.services?.consumes ?? []),
        "requires.capabilities",
    );
    setEquals(
        provides.capabilities,
        modules.flatMap(
            (id) => Object.keys(roleModuleMap.get(id)!.services?.capabilities ?? {}),
        ),
        "provides.capabilities",
    );
}

async function discoverRoles(): Promise<RoleDefinition[]> {
    let definitions: RoleDefinition[];
    if (isCompiledBinary()) {
        let manifest: unknown;
        try {
            manifest = (await import("../generated/roles")).default;
        } catch (err) {
            throw new Error(
                `compiled binary is missing the role manifest (generated/roles.ts) — run \`bun run gen:modules\` before building: ${
                    err instanceof Error ? err.message : String(err)
                }`,
            );
        }
        definitions = manifest as RoleDefinition[];
    } else {
        const root = appPath(ROLE_ROOT);
        const entries = readdirSync(root)
            .sort()
            .filter((entry) => existsSync(join(root, entry, "role.json")));
        definitions = (
            await Promise.all(
                entries.map(async (entry) => {
                    const file = join(root, entry, "role.json");
                    const label = `${ROLE_ROOT}/${entry}/role.json`;
                    let ns: { default?: RoleDefinition };
                    try {
                        ns = (await import(file)) as { default?: RoleDefinition };
                    } catch (err) {
                        throw new Error(
                            `failed to load role ${label}: ${err instanceof Error ? err.message : String(err)}`,
                        );
                    }
                    if (ns.default === undefined)
                        throw new Error(`role ${label} has no default export`);
                    return ns.default;
                }),
            )
        ) as RoleDefinition[];
    }
    return definitions.map((definition) => {
        if (
            typeof definition !== "object" ||
            definition === null ||
            typeof definition.id !== "string" ||
            definition.id === "" ||
            typeof definition.titleKey !== "string" ||
            !Number.isFinite(definition.order) ||
            (definition.taglineKey !== undefined &&
                typeof definition.taglineKey !== "string") ||
            (definition.default !== undefined &&
                typeof definition.default !== "boolean") ||
            (definition.setupSelectable !== undefined &&
                typeof definition.setupSelectable !== "boolean")
        )
            throw new Error(
                `role ${definition?.id ?? "?"}: definition must have string id, titleKey and finite order`,
            );
        return definition;
    });
}

{
    const definitions = await discoverRoles();
    for (const definition of definitions) {
        if (roleIds.has(definition.id))
            throw new Error(`duplicate role definition ${definition.id}`);
        roleIds.add(definition.id);
        validateRole(definition);
    }
    if (definitions.filter((definition) => definition.default).length !== 1)
        throw new Error("role definitions must declare exactly one default role");
    ROLE_DEFINITIONS.push(
        ...definitions.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id)),
    );
}

/** All defined roles, sorted for stable setup/settings presentation. */
export const roleDefinitions = (): readonly RoleDefinition[] =>
    ROLE_DEFINITIONS;

/** The role definitions list (read-only; for the pure role helpers). */
export const ROLES: readonly RoleDefinition[] = ROLE_DEFINITIONS;

/** The valid role ids defined under client/roles. */
export const registeredRoleIds = (): readonly Role[] =>
    ROLE_DEFINITIONS.map((definition) => definition.id);

/** The role declared `default` in its own role.json. */
export const defaultRole = (): Role =>
    ROLE_DEFINITIONS.find((definition) => definition.default)!.id;

/** Whether a value names a role defined under client/roles. */
export const isRegisteredRole = (value: unknown): value is Role =>
    typeof value === "string" && roleIds.has(value);

const byId = new Map(ALL_MODULES.map((m) => [m.id, m]));
const byConfigKey = new Map(ALL_MODULES.map((m) => [m.configKey ?? m.id, m]));

/** A module by id or by its persisted settings key. */
export const moduleById = (id: string): BackendModule | undefined =>
    byId.get(id) ?? byConfigKey.get(id);

/** All registered modules (device + widget), for validation/status views. */
export const allModules = (): { id: string; title: string }[] =>
    ALL_MODULES.map((m) => ({ id: m.id, title: m.title }));

/** The module page that serves `path` (device-relative), if any. */
export function modulePage(path: string): string | undefined {
    for (const mod of ALL_MODULES)
        for (const page of mod.pages ?? [])
            if (page.match.test(path)) return page.page;
    return undefined;
}

/** Dashboard widget types with their default grid size: device widgets
 * (`dashboardWidgets`) plus one per channel-widget hub. */
export const WIDGET_SIZES: ReadonlyMap<string, { w: number; h: number }> =
    new Map(
        ALL_MODULES.flatMap((m) => [
            ...(m.dashboardWidgets ?? []).map(
                (w) => [w.type, w.defaultSize] as const,
            ),
            ...(m.hub ? [[m.hub.widgetType, m.hub.defaultSize] as const] : []),
        ]),
    );

/** Device-bound widget declarations by type (the module's server-side contract). */
const DEVICE_WIDGETS: ReadonlyMap<string, ModuleWidget> = new Map(
    ALL_MODULES.flatMap((m) =>
        (m.dashboardWidgets ?? []).map((w) => [w.type, w] as const),
    ),
);

/** Config parameter names of a device-bound widget type (none for most). */
export const deviceWidgetConfigFields = (
    type: string,
): readonly WidgetConfigField[] => DEVICE_WIDGETS.get(type)?.configFields ?? [];

/** Whether `type` is a fleet widget (offered once; its config names its devices). */
export const isFleetWidgetType = (type: string): boolean =>
    DEVICE_WIDGETS.get(type)?.fleet === true;

/** Run a device widget's module-declared config validation (throws to reject). */
export function validateDeviceWidgetConfig(
    type: string,
    config: Record<string, string>,
    context: WidgetConfigContext,
): void {
    DEVICE_WIDGETS.get(type)?.validateConfig?.(config, context);
}

// ---------------------------------------------------------------------------
// Dashboard actions (the Buttons widget's catalogue)
// ---------------------------------------------------------------------------

/** `<module>.<action>` — the key a Buttons widget config stores per button. */
export const dashboardActionKey = (moduleId: string, actionId: string) =>
    `${moduleId}.${actionId}`;

/**
 * The operator actions a device offers right now, from the registrations of
 * every module that is enabled in `status.modules` and runs on the device's
 * role (per the role's own module list). The control server merges this into
 * the cached status so the dashboard reads the catalogue off `status.actions`
 * without another RPC.
 */
export function dashboardActionsFor(status: Status): DashboardActionEntry[] {
    const role = status.role;
    const out: DashboardActionEntry[] = [];
    for (const m of ALL_MODULES) {
        if (m.dashboardActions === undefined) continue;
        if (!roleServesModule(ROLE_DEFINITIONS, role, m.id)) continue;
        if (status.modules?.[m.configKey ?? m.id]?.enabled !== true) continue;
        // A factory resolves against the device's live status. The control
        // server calls this on every status push, so dynamic action sets
        // (e.g. one mute button per OBS audio source) track the device itself.
        // The cheap checks above run first so the factory isn't invoked for a
        // module that is disabled or not serving this device's role.
        const decl = m.dashboardActions;
        const actions: readonly DashboardAction[] =
            typeof decl === "function" ? decl(status) : decl;
        if (actions.length === 0) continue;
        const methods = new Set(m.methods ?? []);
        for (const a of actions) {
            // Dynamic entries can drift (a factory minting an action whose id
            // the module no longer declares, or a malformed shape): skip them
            // rather than publishing a broken button.
            if (
                !(a instanceof Object) ||
                typeof a.id !== "string" ||
                !a.id ||
                typeof a.label !== "string" ||
                typeof a.method !== "string" ||
                !methods.has(a.method)
            )
                continue;
            out.push({
                ...a,
                key: dashboardActionKey(m.id, a.id),
                module: m.id,
                moduleTitle: m.title,
            });
        }
    }
    return out;
}

// ---------------------------------------------------------------------------
// Dashboard widget hub (channel widgets — device-independent).
//
// One hub instance per widget type serves every widget of that type; wired
// generically from each widget module's `hub` field.
// ---------------------------------------------------------------------------

interface WidgetEntry {
    type: string;
    snapshotKey: string;
    configFields: readonly WidgetConfigField[];
    spec: (
        config: Record<string, string> | undefined,
    ) => readonly (string | null)[];
    create: (publish: (msg: string) => void) => ChannelHub;
    hub: ChannelHub | null;
}

const WIDGETS: WidgetEntry[] = ALL_MODULES.flatMap((m) =>
    m.hub
        ? [
              {
                  type: m.hub.widgetType,
                  snapshotKey: m.hub.snapshotKey,
                  configFields: m.hub.configFields,
                  spec: m.hub.channelSpec,
                  create: m.hub.create,
                  hub: null,
              },
          ]
        : [],
);

/** Whether `type` is a device-independent (channel) widget type. */
export const isChannelWidgetType = (type: string): boolean =>
    WIDGETS.some((w) => w.type === type);

/** Config parameter names per widget type (server validation + dashboard editor). */
export const widgetConfigFields = (
    type: string,
): readonly WidgetConfigField[] =>
    WIDGETS.find((w) => w.type === type)?.configFields ?? [];

/** Wire the channel widget backends to the dashboard websocket topic. */
export function initWidgetHub(publish: (msg: string) => void): void {
    for (const w of WIDGETS) w.hub = w.create(publish);
}

/** The channel specs one widget config subscribes to (`[]` for a
 * non-channel widget type); the dashboards write path diffs these to spot
 * a widget's channel changing. */
export function widgetChannelSpecsForConfig(
    type: string,
    config: Record<string, string> | undefined,
): readonly (string | null)[] {
    return WIDGETS.find((w) => w.type === type)?.spec(config) ?? [];
}

/** Sync the widget backends with the channel widgets' data sources. The
 * channel widgets draw their channels from the projects' global channel
 * definitions: with `channelsOf`, a type's specs are the union of every
 * project that has a widget of that type's channels (`<platform>:<channel>`
 * specs). Without it (tests, legacy callers) the specs come from the widget
 * configs via each type's `channelSpec`. */
export function syncWidgetHub(
    dashboards: ServerDashboard[],
    channelsOf?: (project: string) => readonly string[],
): void {
    for (const w of WIDGETS) {
        const widgets = dashboards.flatMap(
            (dashboard) =>
                dashboard.widgets.filter((widget) => widget.type === w.type),
        );
        const configs = widgets.map((widget) => widget.config);
        const channels = new Set<string>();
        if (channelsOf) {
            const seen = new Set<string>();
            for (const dashboard of dashboards) {
                if (!dashboard.widgets.some((widget) => widget.type === w.type))
                	continue;
                const project = dashboard.project ?? "";
                if (!project || seen.has(project)) continue;
                seen.add(project);
                for (const spec of channelsOf(project))
                	if (spec) channels.add(spec);
            }
        } else {
            for (const spec of widgetChannelSpecs(dashboards, w.type, w.spec))
                channels.add(spec);
        }
        w.hub?.sync(channels, configs);
    }
}

/** Latest per-type samples for warm-starting a dashboard viewer. */
export function widgetHubSnapshot(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const w of WIDGETS) out[w.snapshotKey] = w.hub?.snapshot() ?? {};
    return out;
}

/** A viewer started needing a channel-widget type's channels (refcounted). */
export function acquireWidgetChannels(
    type: string,
    specs: string[],
): void {
    WIDGETS.find((w) => w.type === type)?.hub?.acquire?.(specs);
}

/** A viewer stopped needing a channel-widget type's channels. */
export function releaseWidgetChannels(
    type: string,
    specs: string[],
): void {
    WIDGETS.find((w) => w.type === type)?.hub?.release?.(specs);
}

/** Stop the widget hub (server shutdown). */
export function destroyWidgetHub(): void {
    for (const w of WIDGETS) {
        w.hub?.destroy();
        w.hub = null;
    }
}

/** Channels to keep attached, from one type's dashboard widgets. A widget can
 * contribute several (the merged chat widget, one spec per platform channel). */
export function widgetChannelSpecs(
    dashboards: ServerDashboard[],
    type: string,
    spec: (
        config: Record<string, string> | undefined,
    ) => readonly (string | null)[],
): Set<string> {
    const channels = new Set<string>();
    for (const dash of dashboards)
        for (const w of dash.widgets) {
            if (w.type !== type) continue;
            for (const name of spec(w.config)) if (name) channels.add(name);
        }
    return channels;
}
