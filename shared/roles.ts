/*
 * Environment-independent helpers over role definitions (browser-safe: no
 * discovery, no disk access). Callers pass the role list — the Bun runtime
 * gets it from shared/registry.ts (ROLES), the web bundles from
 * generated/roles.
 */
import type { Role, RoleDefinition } from "./contracts/roles";

/** Whether `moduleId` is listed anywhere in `def`'s module lists
 * (`modules`, `defaultEnabledModules`, `optionalModules`). */
const defServesModule = (def: RoleDefinition, moduleId: string): boolean =>
    def.requires.modules.includes(moduleId) ||
    (def.requires.defaultEnabledModules ?? []).includes(moduleId) ||
    (def.requires.optionalModules ?? []).includes(moduleId);

/** Whether `moduleId` is enabled by default on `def` (listed in `modules` or
 * `defaultEnabledModules`). */
const defEnablesModule = (def: RoleDefinition, moduleId: string): boolean =>
    def.requires.modules.includes(moduleId) ||
    (def.requires.defaultEnabledModules ?? []).includes(moduleId);

/** Whether `moduleId` runs on `role` (listed in any of `def`'s module lists).
 * `undefined` (no role selected) serves nothing. */
export const roleServesModule = (
    roles: readonly RoleDefinition[],
    role: Role | undefined,
    moduleId: string,
): boolean => {
    if (role === undefined) return false;
    const def = roles.find((r) => r.id === role);
    if (def === undefined) return false;
    return defServesModule(def, moduleId);
};

/** Whether `moduleId` is enabled by default on `role` (listed in
 * `modules` or `defaultEnabledModules`). `undefined` (no role selected)
 * enables nothing. */
export const roleEnablesModule = (
    roles: readonly RoleDefinition[],
    role: Role | undefined,
    moduleId: string,
): boolean => {
    if (role === undefined) return false;
    const def = roles.find((r) => r.id === role);
    if (def === undefined) return false;
    return defEnablesModule(def, moduleId);
};

/** The roles on which `moduleId` runs (any module list). */
export const rolesWithModule = (
    roles: readonly RoleDefinition[],
    moduleId: string,
): readonly Role[] =>
    roles.filter((r) => defServesModule(r, moduleId)).map((r) => r.id);
