import type { ModuleInstallSpec } from "../install/types";

/** A role id is owned by the role's own directory under `client/roles` (ROLE_ROOT). */
export type Role = string;

/**
 * Role-wide install rules not owned by any single module (handoff §6.3).
 * Any `ModuleInstallSpec` field except `services` and `hooks`, which are
 * strictly module-scoped. Merged into a synthetic `__role__` plan entry.
 */
export type RoleInstallSpec = Omit<Partial<ModuleInstallSpec>, "services" | "hooks">;

/**
 * A module's default state on a role:
 * - `on` — enabled by default, **required** (the operator cannot disable it)
 * - `optional-on` — enabled by default, but the operator may disable it
 * - `optional-off` — disabled by default (opt-in from the Modules panel /
 *   setup wizard)
 */
export type RoleModuleEnabled = "on" | "optional-on" | "optional-off";

/** One module a role runs, with its default enabled state. */
export interface RoleModule {
    /** The module id (its directory under `client/modules`). */
    name: string;
    /** The module's default state on this role. */
    enabled: RoleModuleEnabled;
}

/** A role's declared dependencies and contributions. */
export interface RoleDefinition {
    id: Role;
    titleKey: string;
    taglineKey?: string;
    order: number;
    default?: boolean;
    setupSelectable?: boolean;
    /**
     * Role-wide install rules (declared in the role.json file). Optional;
     * the device installer merges it as a synthetic `__role__` spec. Never
     * names `services` or `hooks` (module-scoped).
     */
    install?: RoleInstallSpec;
    /** What this role needs from its modules. */
    requires: {
        /**
         * The modules this role runs and each one's default enabled state.
         * All `name`s must exist. `on` modules are required; the `optional-*`
         * ones the operator may toggle.
         */
        modules: readonly RoleModule[];
        /** Capabilities this role's modules consume; the union of their `services.consumes`. */
        capabilities: readonly string[];
    };
    /** Capabilities this role's modules register on the capability bus. */
    provides: {
        capabilities: readonly string[];
    };
}
