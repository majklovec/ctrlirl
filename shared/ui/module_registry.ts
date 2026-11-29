/**
 * Device frontend registry for cards, setup steps, and device events.
 *
 * Modules are discovered through a build-time generated manifest
 * (`generated/modules.frontend.ts`, emitted by `scripts/gen_modules.ts`): one
 * static import per frontend.tsx inside a modules subdirectory, in sorted path
 * order, default-exporting the array. The browser bundle therefore never uses
 * Glob and every module is statically resolved.
 * Adding a module directory with a `frontend.tsx` default export registers it
 * here — no frontend-registry edits (regeneration happens automatically).
 *
 * Frontend-only file: the server never imports it (it mounts the device store
 * at module init). Kept in shared/ui so the module code stays out of the core import
 * graph.
 */
import m from "mithril";
import MANIFEST from "../../generated/modules.frontend";
import ROLES from "../../generated/roles";
import type { RoleDefinition } from "../contracts/roles";
import { registerLogWording } from "../log_messages";
import { roleEnablesModule } from "../roles";
import type {
    DeviceSummary,
    Role,
    Status,
} from "../contracts/wire";
import { type DeviceCard, setFrontendEventSink } from "./device/store";
import type {
    DeviceSummaryColumn,
    FrontendModule,
    FrontendRegistration,
    ModuleSetupStep,
} from "../contracts/frontend_module";

const isRegistration = (mod: unknown): mod is FrontendRegistration =>
    typeof mod === "object" &&
    mod !== null &&
    typeof (mod as FrontendRegistration).id === "string" &&
    typeof (mod as FrontendRegistration).kind === "string";

// The manifest default-exports each module's default export, which is a single
// registration or an array of them (a module can register a device-card plus one
// or more dashboard widgets); flatten to one registration per entry.
export function collectFrontendRegistrations(
    manifest: readonly unknown[],
): FrontendRegistration[] {
    const registrations = manifest.flat().filter(isRegistration);
    for (const reg of registrations) if (reg.log) registerLogWording(reg.log);
    return registrations;
}

export const FRONTS = collectFrontendRegistrations(MANIFEST);

export const FRONTEND_MODULES: FrontendModule[] = FRONTS.filter(
    (mod): mod is FrontendModule => mod.kind === "device-card",
);

export function frontendModulesForStatus(status: Status): FrontendModule[] {
    return FRONTEND_MODULES.filter((mod) => mod.available?.(status) ?? true);
}

/** The setup steps of the modules that a role runs (enabled by default) — the
 * steps never name a role; the role's own module list decides. */
export function setupStepsForRole(role: Role): ModuleSetupStep[] {
    return FRONTEND_MODULES.flatMap((module) =>
        roleEnablesModule(ROLES as readonly RoleDefinition[], role, module.id)
            ? (module.setupSteps ?? [])
            : [],
    );
}

export function deviceSummaryColumnsFor(
    device: DeviceSummary,
): DeviceSummaryColumn[] {
    const columns = new Map<string, DeviceSummaryColumn>();
    for (const module of FRONTEND_MODULES)
        for (const column of module.deviceSummaryColumns ?? [])
            if (column.available(device) && !columns.has(column.id))
                columns.set(column.id, column);
    return [...columns.values()].sort(
        (left, right) => left.order - right.order,
    );
}

export function deviceSummaryColumnDefinitions(): DeviceSummaryColumn[] {
    const columns = new Map<string, DeviceSummaryColumn>();
    for (const module of FRONTEND_MODULES)
        for (const column of module.deviceSummaryColumns ?? [])
            if (!columns.has(column.id)) columns.set(column.id, column);
    return [...columns.values()].sort(
        (left, right) => left.order - right.order,
    );
}

export function moduleCards(status: Status): m.Vnode[] {
    return frontendModulesForStatus(status)
        .sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
        .map((mod) => mod.component(status));
}

// Dispatch a pushed event to every frontend module that handles it.
export function dispatchFrontendEvent(
    event: string,
    data: unknown,
    host?: DeviceCard,
): void {
    for (const mod of FRONTEND_MODULES) mod.handleEvent?.(event, data, host);
}

// Register this dispatcher with the device store. The store is imported from
// module frontends, so it cannot import this registry back (cycle); this is
// the one direction allowed.
setFrontendEventSink(dispatchFrontendEvent);
