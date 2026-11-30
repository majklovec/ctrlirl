/*
 * Environment-independent helpers over role definitions (browser-safe: no
 * discovery, no disk access). Callers pass the role list — the Bun runtime
 * gets it from shared/registry.ts (ROLES), the web bundles from
 * generated/roles.
 */
import type {
    Role,
    RoleDefinition,
    RoleModule,
} from "./contracts/roles";

/** The role's entry for `moduleId` (any `enabled` state), if listed. */
const defModule = (def: RoleDefinition, moduleId: string): RoleModule | undefined =>
    def.requires.modules.find((m) => m.name === moduleId);

/** The `module` entry of `moduleId` on `role` (any `enabled` state).
 * `undefined` when no role is selected, the role is unknown, or the role
 * doesn't list the module. */
export const roleModuleEntry = (
    roles: readonly RoleDefinition[],
    role: Role | undefined,
    moduleId: string,
): RoleModule | undefined => {
    if (role === undefined) return undefined;
    const def = roles.find((r) => r.id === role);
    return def === undefined ? undefined : defModule(def, moduleId);
};

/** Whether `moduleId` runs on `role` (listed in `def`'s `modules`).
 * `undefined` (no role selected) serves nothing. */
export const roleServesModule = (
    roles: readonly RoleDefinition[],
    role: Role | undefined,
    moduleId: string,
): boolean => roleModuleEntry(roles, role, moduleId) !== undefined;

/** Whether `moduleId` is enabled by default on `role` (`enabled` is
 * `on` or `optional-on`). A role that doesn't list the module enables
 * nothing. */
export const roleEnablesModule = (
    roles: readonly RoleDefinition[],
    role: Role | undefined,
    moduleId: string,
): boolean => {
    const entry = roleModuleEntry(roles, role, moduleId);
    return entry !== undefined && entry.enabled !== "optional-off";
};

/** The roles on which `moduleId` runs (listed in the role's `modules`). */
export const rolesWithModule = (
    roles: readonly RoleDefinition[],
    moduleId: string,
): readonly Role[] =>
    roles.filter((r) => defModule(r, moduleId) !== undefined).map((r) => r.id);
