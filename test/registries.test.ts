import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
    defaultModules,
    ensureModuleSlices,
    moduleStarted,
    safeModules,
    startModules,
} from "../client/backend/modules";
import type { ModuleCore } from "../client/backend/module_core";
import { state } from "../client/backend/state";
import type {
    BackendModule,
    Emit,
    Params,
} from "../shared/contracts/backend_module";
import { MODULE_ROOTS } from "../shared/paths";
import {
    ALL_MODULES,
    allModules,
    defaultRole,
    registeredRoleIds,
    roleDefinitions,
} from "../shared/registry";

/**
 * Registry order of the device modules: no module declares `dependencies`
 * anymore, so the topological sort is plain alphabetical order of ids.
 */
// Canonical dependency order (the registry's start order): capability
// providers (modems, network) come before their consumers (encoder).
const DEVICE_ORDER = [
    "broadcaster",
    "modems",
    "network",
    "ctrlink_relay",
    "ctrlink_streamer",
    "encoder",
    "obs",
    "speedtest",
    "srtla",
    "ssh",
    "streamdeck",
    "systeminfo",
    "wifi",
];
/** The channel widget modules (device-independent dashboard widgets). */
const WIDGET_IDS = ["stats", "chat"];

/**
 * The frontend registry cannot be imported outside the browser graph (it
 * mounts the device store at module init), so its discovery is checked from
 * the files: every <root>/<id>/frontend.tsx must default-export at least one
 * registration whose `id` matches its directory, and whose `kind` splits the
 * set into device cards (matching the backend registry) and widgets. A module
 * can register several (e.g. a device-card plus a dashboard widget) by
 * default-exporting an array of them — the registry flattens it.
 */
const appDir = join(import.meta.dir, "..");
/** Every module directory across the module roots (client/modules, server/pages/<page>/modules). */
const moduleDirs = (): { id: string; path: string }[] =>
    MODULE_ROOTS.flatMap((root) =>
        readdirSync(join(appDir, root), { withFileTypes: true })
            .filter((dir) => dir.isDirectory())
            .map((dir) => ({ id: dir.name, path: join(appDir, root, dir.name) })),
    );
const moduleDir = (id: string): string => {
    const found = moduleDirs().find((dir) => dir.id === id);
    if (!found) throw new Error(`no module directory for ${id}`);
    return found.path;
};

/** The id/kind of the object a `const` declares (empty when it is not one). */
function regOf(src: string, name: string): { id?: string; kind?: string } {
    const decl = src.match(new RegExp(`const ${name}[\\s\\S]*?=\\s*`));
    if (!decl) return {};
    const body = src.slice((decl.index ?? 0) + decl[0].length);
    const id = body.match(/\bid:\s*"([^"]+)"/)?.[1];
    const kind = body.match(/\bkind:\s*"([^"]+)"/)?.[1];
    return id && kind ? { id, kind } : {};
}

function scanFrontends(): {
    dir: string;
    registrations: { id: string; kind: string }[];
}[] {
    const out: {
        dir: string;
        registrations: { id: string; kind: string }[];
    }[] = [];
    for (const dir of moduleDirs()) {
        const file = join(dir.path, "frontend.tsx");
        let src: string;
        try {
            src = readFileSync(file, "utf8");
        } catch {
            continue; // module without a frontend (backend-only) — fine
        }
        expect(
            src,
            `${dir}/frontend.tsx has no default export` as string,
        ).toContain("export default");
        // The exported id/kind are read from the object(s) the file
        // default-exports, not the whole file (helper literals like
        // `kind: "text"` must not win). Handle `export default <obj>` and
        // `export default [<obj>, <obj>, …]` (a module registering several).
        const arr = src.match(/export default\s*\[([^\]]*)\]/);
        const single = src.match(/export default\s*(\w+)/);
        const names = (arr ? arr[1] : single?.[1] ?? "")
            .split(",")
            .map((n) => n.trim())
            .filter(Boolean);
        const registrations: { id: string; kind: string }[] = [];
        for (const name of names) {
            const reg = regOf(src, name);
            if (reg.id && reg.kind)
                registrations.push({ id: reg.id, kind: reg.kind });
        }
        expect(
            registrations.length,
            `${dir}/frontend.tsx default-exports no registration` as string,
        ).toBeGreaterThan(0);
        out.push({ dir: dir.id, registrations });
    }
    return out;
}

const ids = (): string[] => allModules().map((mod) => mod.id);

describe("module registries", () => {
    // The device modules are discovered from <root>/*/backend.ts in the
    // canonical dependency order (the registry's start order).
    test("backend registry enumerates the device modules in order", () => {
        const deviceIds = ids().filter((id) => DEVICE_ORDER.includes(id));
        expect(deviceIds).toEqual(DEVICE_ORDER);
    });

    test("backend registry discovers every widget module", () => {
        const all = ids();
        for (const id of WIDGET_IDS)
            expect(all, `missing widget ${id}` as string).toContain(id);
    });

    test("no duplicate module ids", () => {
        const all = ids();
        expect(new Set(all).size).toBe(all.length);
    });

    test("roles are defined uniquely with one default and known modules", () => {
        const definitions = roleDefinitions();
        const roleIds = definitions.map((definition) => definition.id);
        expect(new Set(roleIds).size).toBe(roleIds.length);
        expect(registeredRoleIds()).toEqual(roleIds);
        expect(definitions.filter((definition) => definition.default)).toEqual([
            expect.objectContaining({ id: defaultRole() }),
        ]);
        const moduleIds = new Set(ALL_MODULES.map((module) => module.id));
        for (const definition of definitions)
            for (const { name } of definition.requires.modules)
                expect(
                    moduleIds.has(name),
                    `${definition.id} references unknown module ${name}`,
                ).toBe(true);
    });

    test("role modules carry a valid enabled state and unique names", () => {
        const states = new Set(["on", "optional-on", "optional-off"]);
        for (const definition of roleDefinitions()) {
            expect(definition.requires.modules.length > 0).toBe(true);
            const names = definition.requires.modules.map((m) => m.name);
            expect(new Set(names).size).toBe(names.length);
            for (const m of definition.requires.modules)
                expect(states.has(m.enabled), m.enabled).toBe(true);
        }
    });

    test("frontend discovery: directory name matches a registration id", () => {
        for (const fe of scanFrontends()) {
            // The module's own id (its directory) must be one of the ids it registers.
            expect(
                fe.registrations.map((r) => r.id),
                `${fe.dir}/frontend.tsx doesn't register ${fe.dir}`,
            ).toContain(fe.dir);
        }
    });

    test("device-card frontends cover every backend device-module id", () => {
        // A module without a frontend.tsx (ssh lives on the settings page)
        // has no card by design. Every other backend id must have exactly one
        // card, and no extra card ids may exist.
        const fronts = scanFrontends();
        const cardIds = fronts
            .flatMap((fe) => fe.registrations)
            .filter((r) => r.kind === "device-card")
            .map((r) => r.id);
        const front = new Set(cardIds);
        const expectsCard = new Set(
            fronts
                .filter((fe) => fe.registrations.some((r) => r.kind !== "contributions"))
                .map((fe) => fe.dir),
        );
        const missing = DEVICE_ORDER.filter(
            (id) => !front.has(id) && expectsCard.has(id),
        );
        const extra = [...front].filter(
            (id) => !DEVICE_ORDER.includes(id),
        );
        expect(missing).toEqual([]);
        expect(extra).toEqual([]);
        // The network card owns the interfaces table and the modems card
        // owns the modem panels.
        const networkSrc = readFileSync(
            join(moduleDir("network"), "frontend.tsx"),
            "utf8",
        );
        expect(networkSrc).toContain("interfacesCard");
        const modemsSrc = readFileSync(
            join(moduleDir("modems"), "frontend.tsx"),
            "utf8",
        );
        expect(modemsSrc).toContain("modemsCard");
    });

    test("widget frontends are separate from device modules", () => {
        const f = scanFrontends();
        const backendDeviceIds = new Set(DEVICE_ORDER);
        const widgetIds = f
            .flatMap((fe) => fe.registrations)
            .filter((r) => r.kind === "widget")
            .map((r) => r.id);
        expect(widgetIds.length).toBeGreaterThanOrEqual(2);
        expect(widgetIds.filter((id) => backendDeviceIds.has(id)).length).toBe(
            0,
        );
    });

    test("frontend registry discovers via the generated manifest (no per-module imports, no Glob)", () => {
        const src = readFileSync(
            join(appDir, "shared", "ui", "module_registry.ts"),
            "utf8",
        );
        expect(src).not.toMatch(/modules\/[\w-]+\/frontend/);
        expect(src).not.toMatch(
            /import\.meta\.glob|Bun\.Glob|from "bun\/glob"|modules\/\*\/frontend/,
        );
        expect(src).toMatch(
            /from "\.\.\/\.\.\/generated\/modules\.frontend\*?";/,
        );
        const manifest = join(
            import.meta.dir,
            "..",
            "generated",
            "modules.frontend.ts",
        );
        expect(statSync(manifest).size).toBeGreaterThan(0);
        expect(readFileSync(manifest, "utf8")).toMatch(/AUTO-GENERATED/i);
    });

    test("server widget frontends stay out of the device manifest", () => {
        const generated = join(appDir, "generated");
        const devices = readFileSync(join(generated, "modules.frontend.ts"), "utf8");
        const widgets = readFileSync(join(generated, "widgets.frontend.ts"), "utf8");
        expect(devices).toContain("../client/modules/");
        expect(devices).not.toContain("../server/");
        expect(widgets).toContain("../server/pages/dashboards/modules/");
        expect(widgets).not.toContain("../client/");
    });

    test("settings framework discovers via the generated manifest (no per-module imports)", () => {
        const settings = readFileSync(
            join(appDir, "client", "frontend", "settings.tsx"),
            "utf8",
        );
        expect(settings).not.toMatch(/modules\/[\w-]+\/settings/);
        const framework = readFileSync(
            join(appDir, "client", "frontend", "modules.tsx"),
            "utf8",
        );
        expect(framework).not.toMatch(/modules\/[\w-]+\/settings/);
        expect(framework).toMatch(
            /from "(\.\.\/)+generated\/modules\.settings\*?"/,
        );
        const manifest = join(
            import.meta.dir,
            "..",
            "generated",
            "modules.settings.ts",
        );
        expect(statSync(manifest).size).toBeGreaterThan(0);
        expect(readFileSync(manifest, "utf8")).toMatch(/AUTO-GENERATED/i);
    });

    test("backend registry discovers by directory scan + compiled-binary manifest, no per-module imports", () => {
        const src = readFileSync(
            join(import.meta.dir, "..", "shared", "registry.ts"),
            "utf8",
        );
        expect(src).not.toMatch(/modules\/[\w-]+\/backend/);
        expect(src).toMatch(/for \(const root of MODULE_ROOTS\)/);
        // Compiled binaries (bun build --compile) cannot run the scan — they
        // fall back to the generated manifest, like the frontend registry.
        expect(src).toMatch(/"\.\.\/generated\/modules\.backend"/);
        const manifest = join(
            import.meta.dir,
            "..",
            "generated",
            "modules.backend.ts",
        );
        expect(statSync(manifest).size).toBeGreaterThan(0);
        expect(readFileSync(manifest, "utf8")).toMatch(/AUTO-GENERATED/i);
    });

    // The import-graph boundary (core never imports a module, modules never
    // import each other, client/server only meet through shared/) is pinned
    // by test/boundaries.test.ts.

    test("core frontend pages compose module contributions without feature branches", () => {
        // Client pages live flat in client/frontend/ (the flatten refactor
        // dropped the old ts/ subdirectory). Server pages are page-slice pages
        // read by their explicit server/pages/… paths below.
        const readClientPage = (name: string) =>
            readFileSync(join(appDir, "client", "frontend", name), "utf8");
        const app = readClientPage("device_page.tsx");
        const dashboard = readFileSync(
            join(appDir, "server", "pages", "dashboards", "frontend", "dashboard_widgets.tsx"),
            "utf8",
        );
        const setup = readClientPage("setup.tsx");
        /* The device list page is a page-slice page now (01-refactor):
         * server/pages/devices/frontend/device_list.tsx. */
        const devices = readFileSync(
            join(appDir, "server", "pages", "devices", "frontend", "device_list.tsx"),
            "utf8",
        );

        expect(app).not.toMatch(
            /moduleCard\(["'](encoder|relay|obs)/,
        );
        expect(app).not.toMatch(/status\.role\s*[!=]|status\.modules/);
        expect(dashboard).not.toMatch(/ROLE_WIDGET_TYPES|CARD_MODULE/);
        expect(dashboard).not.toMatch(
            /case ["'](encoder|srtla|relay|obs)["']/,
        );
        expect(dashboard).not.toContain("modules/obs");
        expect(setup).not.toMatch(
            /encoderHost|srtlaRemoteHost|setup\.step\.encoder/,
        );
        expect(setup).not.toContain("module_registry");
        expect(devices).not.toMatch(/hasEncoder|\.encoder\b/);
    });

    test("device modules declare their frontend contributions", () => {
        const frontend = (id: string) =>
            readFileSync(join(moduleDir(id), "frontend.tsx"), "utf8");
        const encoder = frontend("encoder");
        const obs = frontend("obs");

        for (const source of [encoder]) {
            expect(source).toContain("available:");
            expect(source).toContain("dashboardWidgets:");
            expect(source).toContain("deviceSummaryColumns:");
        }
        expect(obs).toContain("available:");
        expect(obs).toContain("dashboardWidgets:");
        expect(obs).not.toContain("st.obs");
        const setup = readFileSync(join(appDir, "generated", "modules.setup.ts"), "utf8");
        for (const id of ["encoder", "obs"])
            expect(setup).toContain(`../client/modules/${id}/setup`);
        expect(setup).not.toContain("/frontend");
    });

    // "frontend modules do not import one another" is covered by
    // test/boundaries.test.ts ("a module never imports another module").

    test("the encoder owns its dedicated pipeline editor page", () => {
        const modulePage = join(moduleDir("encoder"), "pages", "pipelineedit.html");
        expect(existsSync(modulePage)).toBe(true);
        expect(readFileSync(modulePage, "utf8")).toContain(
            "../pipeline_editor.tsx",
        );
        expect(
            existsSync(join(appDir, "client", "frontend", "pages", "pipelineedit.html")),
        ).toBe(false);
    });
});

// Role presets come from the role definitions: each role's `modules` list
// carries its default state (`on` / `optional-on` are on, `optional-off` off).
describe("role presets from the registrations", () => {
    test("default modules follow the roles each module serves", () => {
        const on = (role: Parameters<typeof defaultModules>[0]) =>
            Object.entries(defaultModules(role))
                .filter(([, slice]) => slice.enabled)
                .map(([key]) => key)
                .sort();
        // The CtrLink streamer runs always on encoders (no start/stop);
        // ssh/speedtest/systeminfo are default-on, obs/streamdeck/wifi opt-in.
        expect(on("encoder")).toEqual([
            "ctrlink_streamer",
            "encoder",
            "modems",
            "network",
            "speedtest",
            "srtla",
            "ssh",
            "systeminfo",
        ]);
        // The relay box runs the network module (iface bonding + detection)
        // and keeps its modem uplinks dialled.
        expect(on("ctrlink_relay")).toEqual([
            "modems",
            "network",
            "speedtest",
            "ssh",
            "systeminfo",
        ]);
        expect(on("obs")).toEqual(["obs", "speedtest", "ssh", "systeminfo"]);
    });

    test("a module's stored slice key is its id unless it declares a configKey", () => {
        const encoder = ALL_MODULES.find((m) => m.id === "encoder");
        expect(encoder?.configKey).toBeUndefined();
        expect(defaultModules("encoder")).toHaveProperty("encoder");
        expect(defaultModules("encoder")).not.toHaveProperty("pipeline");
    });

    test("status view exposes the encoder module flag", () => {
        const saved = state.settings.modules;
        try {
            state.settings.modules = defaultModules("encoder");
            const view = safeModules() as { encoder?: { enabled: boolean } };
            expect(view.encoder).toEqual({ enabled: true });
        } finally {
            state.settings.modules = saved;
        }
    });

    test("ensureModuleSlices backfills new fields and keeps stored values", () => {
        const saved = state.settings.modules;
        const role = state.settings.role;
        try {
            state.settings.modules = {
                "obs": {
                    enabled: true,
                    obsUrl: "ws://1.2.3.4:4455",
                },
            };
            const modules = ensureModuleSlices("encoder");
            expect(modules["obs"]).toMatchObject({
                enabled: true,
                obsUrl: "ws://1.2.3.4:4455",
                sceneEvents: true,
            });
            expect(modules.encoder).toEqual({ enabled: true });
        } finally {
            state.settings.modules = saved;
            state.settings.role = role;
        }
    });
});

describe("module start on a fresh device (no config file, no slices)", () => {
    const storedModules = () => state.settings.modules;
    const save = () => ({
        modules: state.settings.modules,
        role: state.settings.role,
    });
    const restore = (saved: {
        modules: typeof state.settings.modules;
        role: typeof state.settings.role;
    }) => {
        state.settings.modules = saved.modules;
        state.settings.role = saved.role;
    };

    const makeStub = (id: string, emitOf: { current: Emit | undefined }) => {
        const mod: BackendModule<ModuleCore> = {
            kind: "device",
            id,
            title: id,
            methods: [],
            events: [],
            async start(ctx) {
                emitOf.current = ctx.emit;
            },
            async stop() {
                emitOf.current = undefined;
            },
            async dispatch() {
                return { ok: true };
            },
        };
        return mod;
    };

    test("startModules seeds default slices and wires every default-enabled module's emit", async () => {
        // The stubs must name modules the `encoder` role enables by default
        // (its `requires.modules`), so the fresh-device seed turns them on:
        // under the role model a module a role doesn't serve stays disabled.
        const a = { current: undefined as Emit | undefined };
        const b = { current: undefined as Emit | undefined };
        const saved = save();
        try {
            state.settings.role = "encoder";
            state.settings.modules = undefined;
            await startModules([makeStub("encoder", a), makeStub("network", b)]);

            // Slices are seeded with the role defaults.
            expect(storedModules()).toMatchObject({
                encoder: { enabled: true },
                network: { enabled: true },
            });
            // Both modules started, and their start() captured the emit —
            // the regression: without the seed the slices were missing, the
            // modules never started, and every event was silently dropped.
            expect(a.current, "encoder emit wired").toBeInstanceOf(Function);
            expect(b.current, "network emit wired").toBeInstanceOf(Function);
        } finally {
            restore(saved);
        }
    });

    test("startModules honors an explicit disable over the default", async () => {
        const a = { current: undefined as Emit | undefined };
        const b = { current: undefined as Emit | undefined };
        const saved = save();
        try {
            state.settings.role = "encoder";
            state.settings.modules = {
                "encoder": { enabled: false },
                "network": { enabled: true },
            };
            await startModules([makeStub("encoder", a), makeStub("network", b)]);

            expect(a.current, "encoder stays stopped").toBeUndefined();
            expect(b.current, "network emit wired").toBeInstanceOf(Function);
        } finally {
            restore(saved);
        }
    });
});
