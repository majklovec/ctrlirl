/*
 * Architectural boundaries, pinned from the import graph.
 *
 * The rules are expressed against a LAYOUT description so a directory move
 * only touches that table, never the assertions:
 *
 *   1. core code never imports a module (`<moduleRoot>/<id>/…`); the
 *      generated manifests are the only door.
 *   2. a module never imports another module (cross-module services go
 *      through named capabilities on the bus).
 *   3. browser code (every .tsx, plus the listed browser roots) never imports
 *      backend code at runtime — `import type` is erased and allowed.
 *   4. the client and server sides only meet through shared/ (and the
 *      generated manifests); listed exceptions are the deliberate doors.
 *   5. a module reaches the core only through shared/ at runtime — the
 *      contracts, the UI kit, the helpers; core process files are imported
 *      as types at most (`ModuleCore`, the settings-page `ModuleDef`).
 *
 * Specifiers are resolved relative to the importing file, so the checks are
 * about *where* a dependency lives, not how the path is spelled.
 */
import { describe, expect, test } from "bun:test";
import { type Dirent, existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
	MODULE_ROOTS,
	OVERLAY_ELEMENT_ROOT,
	OVERLAY_PAGE_ROOT,
} from "../shared/paths";
import { registeredRoleIds } from "../shared/registry";

const ROOT = resolve(import.meta.dir, "..");

interface Side {
	name: string;
	dirs: string[];
	/** Directories this side may import even though they belong to the other side. */
	allow?: string[];
}

interface Layout {
	/** Directories scanned for module entry points. */
	moduleRoots: readonly string[];
	/** Additional source trees owned by a registered module. */
	moduleSourceRoots: readonly { module: string; root: string }[];
	/** Registration files kept alongside page code rather than in a module directory. */
	moduleSourceFiles: readonly { module: string; file: string }[];
	/** Core code: must not import any module. */
	coreRoots: string[];
	/** Code that only ever runs in the browser (in addition to every .tsx file). */
	browserRoots: string[];
	/** Code that only ever runs in Bun. */
	backendRoots: string[];
	/** Generated manifests: the sanctioned door from core into the modules. */
	generatedDir: string;
	/** Process sides that must stay isolated from each other. */
	sides: Side[];
	/** The only directory a module may import from outside itself at runtime. */
	moduleApi: string;
}

const LAYOUT: Layout = {
	moduleRoots: MODULE_ROOTS,
	moduleSourceRoots: [
		{ module: OVERLAY_PAGE_ROOT, root: OVERLAY_ELEMENT_ROOT },
		{ module: OVERLAY_PAGE_ROOT, root: `${OVERLAY_PAGE_ROOT}/lib` },
	],
	moduleSourceFiles: [
		{
			module: OVERLAY_PAGE_ROOT,
			file: `${OVERLAY_PAGE_ROOT}/backend/backend.ts`,
		},
		{
			module: OVERLAY_PAGE_ROOT,
			file: `${OVERLAY_PAGE_ROOT}/backend/overlay_schema.ts`,
		},
		{
			module: OVERLAY_PAGE_ROOT,
			file: `${OVERLAY_PAGE_ROOT}/frontend/overlay_elements.tsx`,
		},
	],
	coreRoots: [
		"client/backend",
		"client/frontend",
		"server/core",
		"server/shell",
		"server/pages",
		"shared",
	],
	browserRoots: ["client/frontend", "server/shell", "shared/ui"],
	backendRoots: ["client/backend", "server/core"],
	generatedDir: "generated",
	moduleApi: "shared",
	sides: [
		{ name: "client", dirs: ["client"] },
		{ name: "server", dirs: ["server"] },
	],
};

const SOURCE_RE = /\.(ts|tsx)$/;

function walk(dir: string): string[] {
	let entries: Dirent[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch {
		return [];
	}
	return entries.flatMap((entry) =>
		entry.isDirectory()
			? walk(join(dir, entry.name))
			: SOURCE_RE.test(entry.name)
				? [join(dir, entry.name)]
				: [],
	);
}

const sourcesUnder = (dirs: readonly string[]): string[] => [
	...new Set(dirs.flatMap((dir) => walk(join(ROOT, dir)))),
];

const isUnder = (file: string, dir: string): boolean => {
	const rel = relative(join(ROOT, dir), file);
	return rel !== "" && !rel.startsWith("..") && !rel.startsWith(sep);
};

const MODULE_ENTRIES = [
	"backend.ts",
	"frontend.tsx",
	"setup.tsx",
	"settings.tsx",
	"overlay_schema.ts",
	"overlay_elements.tsx",
];

// Prefer independent registrations over the built-in element collection.
const MODULE_DIRS = LAYOUT.moduleRoots
	.flatMap((root) =>
		readdirSync(join(ROOT, root), { withFileTypes: true })
			.filter((entry) => entry.isDirectory())
			.map((entry) => `${root}/${entry.name}`)
			.filter(
				(dir) =>
					!LAYOUT.moduleSourceFiles.some(({ file }) => dirname(file) === dir),
			)
			.filter((dir) =>
				MODULE_ENTRIES.some((entry) => existsSync(join(ROOT, dir, entry))),
			),
	)
	.sort((a, b) => b.length - a.length);

const MODULE_SOURCES = [
	...sourcesUnder([
		...MODULE_DIRS,
		...LAYOUT.moduleSourceRoots.map(({ root }) => root),
	]),
	...LAYOUT.moduleSourceFiles.map(({ file }) => join(ROOT, file)),
];

function moduleOf(file: string): string | undefined {
	return (
		MODULE_DIRS.find((dir) => file === join(ROOT, dir) || isUnder(file, dir)) ??
		LAYOUT.moduleSourceFiles.find(
			({ file: source }) =>
				file === join(ROOT, source) ||
				file === join(ROOT, source.replace(/\.(ts|tsx)$/, "")),
		)?.module ??
		LAYOUT.moduleSourceRoots.find(({ root }) => isUnder(file, root))?.module
	);
}

const stripComments = (src: string): string =>
	src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

interface Import {
	line: number;
	spec: string;
	target: string;
	typeOnly: boolean;
}

const IMPORT_RE =
	/\bimport\s*\(\s*["']([^"']+)["']\s*\)|\bimport\s*["']([^"']+)["']|\bimport\s+type\b[^;]*?from\s*["']([^"']+)["']|\bimport\b[^;]*?from\s*["']([^"']+)["']|\bexport\s+type\b[^;]*?from\s*["']([^"']+)["']|\bexport\b[^;]*?from\s*["']([^"']+)["']/g;

/** Relative imports of a file, resolved to absolute paths (bare specifiers skipped). */
function importsOf(file: string): Import[] {
	const src = stripComments(readFileSync(file, "utf8"));
	const out: Import[] = [];
	for (const m of src.matchAll(IMPORT_RE)) {
		const spec = m[1] ?? m[2] ?? m[3] ?? m[4] ?? m[5] ?? m[6];
		if (!spec?.startsWith(".")) continue;
		out.push({
			line: src.slice(0, m.index).split("\n").length,
			spec,
			target: resolve(dirname(file), spec),
			typeOnly: m[3] !== undefined || m[5] !== undefined,
		});
	}
	return out;
}

const describeOffender = (file: string, imp: Import): string =>
	`${relative(ROOT, file)}:${imp.line} → ${imp.spec}`;

describe("architectural boundaries", () => {
	test("core never imports a module (only the generated manifests)", () => {
		const offenders: string[] = [];
		for (const file of sourcesUnder(LAYOUT.coreRoots)) {
			if (moduleOf(file)) continue;
			for (const imp of importsOf(file))
				if (moduleOf(imp.target)) offenders.push(describeOffender(file, imp));
		}
		expect(offenders).toEqual([]);
	});

	test("a module never imports another module", () => {
		const offenders: string[] = [];
		for (const file of MODULE_SOURCES) {
			const own = moduleOf(file);
			for (const imp of importsOf(file)) {
				const other = moduleOf(imp.target);
				if (other && other !== own) offenders.push(describeOffender(file, imp));
			}
		}
		expect(offenders).toEqual([]);
	});

	test("a module never names a role (the role→module knowledge lives in client/roles)", () => {
		// The inversion under test: a module must gate its own UI on
		// `roleServes(role, <its own id>)` (shared/ui/role_view), never list or
		// compare the roles it belongs to. The role owns that mapping.
		const roleIds = registeredRoleIds();
		const literal = roleIds.join("|");
		const patterns: Array<{ name: string; re: RegExp }> = [
			{ name: "a roleIcons contribution", re: /\broleIcons\b/ },
			{ name: "a setup-step roles: field", re: /\broles:\s*["'{[]/ },
			{
				name: `a comparison of a device role against a role id (${[
					...roleIds,
				].join(", ")})`,
				re: new RegExp(
					`(\\.role|role\\(\\))\\s*[!=]==?\\s*["'](?:${literal})["']`,
				),
			},
		];
		const offenders: string[] = [];
		for (const file of MODULE_SOURCES) {
			const src = stripComments(readFileSync(file, "utf8"));
			for (const { name, re } of patterns)
				if (re.test(src)) offenders.push(`${relative(ROOT, file)}: ${name}`);
		}
		expect(offenders).toEqual([]);
	});

	test("browser code never imports backend code at runtime", () => {
		const browserFiles = new Set<string>([
			...sourcesUnder(LAYOUT.browserRoots),
			...[...MODULE_SOURCES, ...sourcesUnder(["shared"])].filter((f) =>
				f.endsWith(".tsx"),
			),
		]);
		const offenders: string[] = [];
		for (const file of browserFiles)
			for (const imp of importsOf(file))
				if (
					!imp.typeOnly &&
					LAYOUT.backendRoots.some((dir) => isUnder(imp.target, dir))
				)
					offenders.push(describeOffender(file, imp));
		expect(offenders).toEqual([]);
	});

	test("the generated manifests are the only core→module door", () => {
		const generated = sourcesUnder([LAYOUT.generatedDir]);
		expect(generated.length).toBeGreaterThan(0);
		for (const file of generated)
			expect(readFileSync(file, "utf8")).toMatch(/AUTO-GENERATED/);
	});

	test("a module reaches the core only through shared/ at runtime", () => {
		const offenders: string[] = [];
		for (const file of MODULE_SOURCES) {
			const own = moduleOf(file);
			for (const imp of importsOf(file)) {
				if (imp.typeOnly) continue;
				if (moduleOf(imp.target) === own) continue;
				if (isUnder(imp.target, LAYOUT.moduleApi)) continue;
				offenders.push(describeOffender(file, imp));
			}
		}
		expect(offenders).toEqual([]);
	});

	test("client and server sides only meet through shared/", () => {
		const offenders: string[] = [];
		for (const side of LAYOUT.sides) {
			const foreign = LAYOUT.sides.filter((s) => s !== side);
			for (const file of sourcesUnder(side.dirs))
				for (const imp of importsOf(file)) {
					if (imp.typeOnly) continue;
					if (side.allow?.some((dir) => isUnder(imp.target, dir))) continue;
					if (
						foreign.some((s) => s.dirs.some((dir) => isUnder(imp.target, dir)))
					)
						offenders.push(describeOffender(file, imp));
				}
		}
		expect(offenders).toEqual([]);
	});
});
