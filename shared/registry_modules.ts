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
 * message. Roles (registry_roles.ts), the widget declarations
 * (registry_widgets.ts) and the channel widget hub (registry_widget_hub.ts)
 * all build on `ALL_MODULES`; registry.ts is the facade consumers import.
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type {
	BackendModule,
	DashboardAction,
	ModulePage,
} from "@shared/contracts/backend_module";
import { registerLogWording } from "@shared/log_messages";
import { appPath, MODULE_ROOTS } from "@shared/paths";
import { isCompiledBinary } from "@shared/util";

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
				throw new Error(`module ${mod.id} depends on unknown module ${dep}`);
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

export const isStringArray = (v: unknown): v is string[] =>
	Array.isArray(v) && v.every((x) => typeof x === "string");

function validate(mod: unknown, file: string): asserts mod is BackendModule {
	if (typeof mod !== "object" || mod === null)
		throw new Error(`module registration in ${file} is not an object`);
	const m = mod as Record<string, unknown>;
	const id = typeof m.id === "string" ? m.id : null;
	if (m.kind !== "device" && m.kind !== "widget")
		throw new Error(`module ${id ?? file}: kind must be "device" or "widget"`);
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
			throw new Error(`module ${id}: services.consumes must be a string array`);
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
			throw new Error(`module ${id}: pages must be { match: RegExp, page }[]`);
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
				throw new Error(`module ${id}: duplicate dashboard action ${a.id}`);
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
