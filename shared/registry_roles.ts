import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Role, RoleDefinition } from "@shared/contracts/roles";
import { appPath, ROLE_ROOT } from "@shared/paths";
import { ALL_MODULES, isStringArray } from "@shared/registry_modules";
import { isCompiledBinary } from "@shared/util";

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
export const ROLE_DEFINITIONS: RoleDefinition[] = [];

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
	if (
		provides === undefined ||
		provides === null ||
		!isStringArray(provides.capabilities)
	)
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
		modules.flatMap((id) =>
			Object.keys(roleModuleMap.get(id)!.services?.capabilities ?? {}),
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
		definitions = (await Promise.all(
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
		)) as RoleDefinition[];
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
		...definitions.sort(
			(a, b) => a.order - b.order || a.id.localeCompare(b.id),
		),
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
