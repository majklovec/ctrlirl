// Build-time generated module manifests.
//
// Emits manifests, one static import per module (sorted for
// deterministic output), default-exporting the registrations as an array.
// Each file lists paths only — it never imports a module — so a broken module
// cannot break the generator:
//
// Modules live under the roots listed in shared/paths.ts (MODULE_ROOTS).
// Every manifest spans them unless it specifies narrower roots.
//
//   generated/modules.frontend.ts — device frontend registrations.
//   generated/widgets.frontend.ts — server widget frontend registrations.
//   generated/modules.setup.ts — setup steps keyed by device module directory.
//   generated/modules.settings.ts — one import per <root>/<id>/settings.tsx;
//   the settings framework (client/frontend/modules.tsx) registers each module's
//   settings card from this manifest.
//   generated/overlay_schemas.ts  — one import per <root>/<id>/overlay_schema.ts
//   (overlay element schemas, used by the scene validator on both sides).
//   generated/overlay_elements.ts — one import per <root>/<id>/overlay_elements.tsx
//   (the browser half of the overlay elements: rendering + inspector).
//   generated/modules.backend.ts  — one import per <root>/<id>/backend.ts;
//   used by the compiled binaries (bun build --compile), where the runtime
//   directory scan in shared/registry.ts cannot reach disk (import.meta.url
//   lives in Bun's virtual /$bunfs mount).
//   generated/roles.ts            — one import per client/roles/<id>/role.json;
//   the role definitions (their requires/provides module + capability lists),
//   default-exported as an array. The compiled binaries read roles from it
//   (shared/registry.ts) and the web bundles gate module visibility by it.
//   generated/role_icons.ts       — the client/roles/<id>/icon.svg role
//   pictograms as URL assets keyed by role id; the core's role tags, setup
//   wizard and device list render them (no role id is drawn in core code).
//   generated/role_diagrams.ts    — the client/roles/<id>/diagram.svg
//   architecture diagrams as URL assets keyed by role id; the device setup
//   wizard shows the diagram in the card of the role it illustrates.
//   generated/module_icons.ts     — the client/modules/<id>/icon.svg module
//   pictograms as URL assets keyed by module id; the device Modules panel
//   renders them (no module id is drawn in core code).
//   generated/version.ts — the package.json version for the UI footer.
//   generated/i18n.ts — every catalog (i18n/<lang>.json, each
//   <root>/<id>/i18n/<lang>.json and each client/roles/<id>/i18n/<lang>.json)
//   inlined per language, for the compiled binaries (shared/i18n.ts merges
//   them; unbundled runs scan the disk).
//   generated/migrations.ts — the control server's server/core/migrations/*.sql
//   files inlined as name→SQL, for the compiled binaries (server/core/db.ts
//   applies them from disk when unbundled).
//   generated/pipelines.ts — every pipeline/** file inlined as
//   relative path→text, so a bare compiled binary (no app/pipeline tree
//   beside it) seeds the default pipelines dir on first run.
//
// Runs in Bun (not the browser) and is re-invoked by server.ts before it
// bundles the web UI, plus by package.json `predev`/`pretest` and the release
// workflow before the compiled builds. Regenerated on demand; only rewrites a
// file when the output actually changes so watch loops don't churn it.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
	CORE_I18N_DIR,
	DEVICE_MODULE_ROOT,
	MIGRATIONS_DIR,
	MODULE_ROOTS,
	PIPELINES_DIR,
	ROLE_ROOT,
} from "@shared/paths";

// The app dir is the scan base so the relative patterns below resolve the
// same way regardless of the CWD.
const baseDir = fileURLToPath(new URL("..", import.meta.url));
const generatedDir = fileURLToPath(new URL("../generated/", import.meta.url));
await mkdir(generatedDir, { recursive: true });

/** An output file under generated/. */
function generatedPath(name: string): string {
	return fileURLToPath(new URL(`../generated/${name}`, import.meta.url));
}

/** All matches of `pattern` (scanned from the app root), "/"-normalised and sorted. */
async function scanSorted(pattern: string): Promise<string[]> {
	const matches: string[] = [];
	for await (const p of new Bun.Glob(pattern).scan({ cwd: baseDir }))
		matches.push(p.split(sep).join("/"));
	matches.sort();
	return matches;
}

interface ManifestSpec {
	outFile: string; // fileURLToPath'ed output path
	file: string; // the per-module file to collect, e.g. frontend.tsx
	variable: string; // import base name, e.g. m / b
	purpose: string; // header line describing the manifest
	roots?: readonly string[];
	keyByModule?: boolean;
}

async function buildManifest(spec: ManifestSpec): Promise<void> {
	const matches = (
		await Promise.all(
			(spec.roots ?? MODULE_ROOTS).map((root) =>
				scanSorted(`${root}/*/${spec.file}`),
			),
		)
	).flat();
	matches.sort();

	const lines = [
		"// AUTO-GENERATED by scripts/gen_modules.ts — do not edit.",
		`// ${spec.purpose}`,
		"// One static import per matching module, in sorted path order.",
		"",
	];

	const registrations = matches.map((path, i) => {
		// Generated files live in generated/, so imports step back to the app dir.
		const specifier = path.replace(/\.(tsx?|js)$/, "");
		const name = `${spec.variable}${i}`;
		lines.push(`import ${name} from "../${specifier}";`);
		return spec.keyByModule
			? `[${JSON.stringify(basename(dirname(path)))}]: ${name}`
			: name;
	});

	lines.push(
		"",
		spec.keyByModule
			? `export default {${registrations.join(", ")}};`
			: `export default [${registrations.join(", ")}] as unknown[];`,
		"",
	);

	await writeIfChanged(spec.outFile, lines.join("\n"));
	console.log(
		`[gen_modules] ${spec.outFile.split(sep).pop()} → ${matches.length} ${spec.file} module(s)`,
	);
}

/** Write `outFile` only when its content changed (keeps watch loops quiet). */
async function writeIfChanged(outFile: string, next: string): Promise<void> {
	let prev = "";
	try {
		prev = await readFile(outFile, "utf8");
	} catch {
		/* missing — will write */
	}
	if (next !== prev) await writeFile(outFile, next);
}

/** generated/roles.ts: one import per client/roles/<id>/role.json (the role
 * definitions), for the compiled binaries (shared/registry.ts) and the web
 * bundles (which gate module visibility by a role's module list). */
async function buildRolesManifest(): Promise<void> {
	const matches = await scanSorted(`${ROLE_ROOT}/*/role.json`);
	const lines = [
		"// AUTO-GENERATED by scripts/gen_modules.ts — do not edit.",
		"// One static import per client/roles/<id>/role.json, in sorted path order.",
		"",
		...matches.map(
			(path, i) =>
				`import r${i} from "../${path.replace(/\.(tsx?|js)$/, "")}";`,
		),
		"",
		matches.length
			? `export default [${matches.map((_, i) => `r${i}`).join(", ")}] as unknown[];`
			: "export default [] as unknown[];",
		"",
	];
	await writeIfChanged(generatedPath("roles.ts"), lines.join("\n"));
	console.log(`[gen_modules] roles.ts → ${matches.length} role(s)`);
}

/** generated/role_icons.ts / role_diagrams.ts: each role's SVG asset
 * (`icon.svg` pictogram or `diagram.svg` architecture diagram) as a URL
 * asset keyed by role id. */
async function buildRoleAssetManifest(kind: "icon" | "diagram"): Promise<void> {
	const matches = await scanSorted(`${ROLE_ROOT}/*/${kind}.svg`);
	const roleId = (path: string) =>
		path.match(new RegExp(`roles/([^/]+)/${kind}\\.svg$`))?.[1] ?? "";
	const file = `role_${kind === "icon" ? "icons" : "diagrams"}.ts`;
	const lines = [
		"// AUTO-GENERATED by scripts/gen_modules.ts — do not edit.",
		kind === "icon"
			? "// Each role's pictogram (client/roles/<id>/icon.svg) as a URL asset, keyed by role id."
			: "// Each role's architecture diagram (client/roles/<id>/diagram.svg) as a URL asset, keyed by role id.",
		"",
		...matches.map((path, i) => `import ${kind[0]}${i} from "../${path}";`),
		"",
		"export default {",
		...matches.map(
			(path, i) => `\t${JSON.stringify(roleId(path))}: ${kind[0]}${i},`,
		),
		"} as Record<string, string>;",
		"",
	];
	await writeIfChanged(generatedPath(file), lines.join("\n"));
	console.log(`[gen_modules] ${file} → ${matches.length} ${kind}(s)`);
}

/** generated/module_icons.ts: each device module's pictogram
 * (client/modules/<id>/icon.svg) as a URL asset keyed by module id. */
async function buildModuleIconManifest(): Promise<void> {
	const matches = await scanSorted(`${DEVICE_MODULE_ROOT}/*/icon.svg`);
	const moduleId = (path: string) =>
		path.match(new RegExp(`modules/([^/]+)/icon\\.svg$`))?.[1] ?? "";
	const lines = [
		"// AUTO-GENERATED by scripts/gen_modules.ts — do not edit.",
		"// Each device module's pictogram (client/modules/<id>/icon.svg) as a URL asset, keyed by module id.",
		"",
		...matches.map((path, i) => `import mi${i} from "../${path}";`),
		"",
		"export default {",
		...matches.map((path, i) => `\t${JSON.stringify(moduleId(path))}: mi${i},`),
		"} as Record<string, string>;",
		"",
	];
	await writeIfChanged(generatedPath("module_icons.ts"), lines.join("\n"));
	console.log(`[gen_modules] module_icons.ts → ${matches.length} icon(s)`);
}

/** generated/i18n.ts: per language, the core catalog followed by each module's and role's. */
async function buildI18nManifest(): Promise<void> {
	// Glob yields OS separators; scanSorted normalises so the language key
	// and the import specifiers come out identical on Windows.
	const files = (
		await Promise.all(
			[
				`${CORE_I18N_DIR}/*.json`,
				...MODULE_ROOTS.map((root) => `${root}/*/i18n/*.json`),
				`${ROLE_ROOT}/*/i18n/*.json`,
			].map(scanSorted),
		)
	).flat();
	files.sort();
	const byLang = new Map<string, string[]>();
	files.forEach((path, i) => {
		const lang = path.slice(path.lastIndexOf("/") + 1, -".json".length);
		const list = byLang.get(lang) ?? [];
		list.push(`c${i}`);
		byLang.set(lang, list);
	});
	const lines = [
		"// AUTO-GENERATED by scripts/gen_modules.ts — do not edit.",
		"// Every i18n catalog (core, then each module's) per language, for the compiled binaries.",
		"",
		...files.map((path, i) => `import c${i} from "../${path}";`),
		"",
		"export default {",
		...[...byLang.entries()]
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([lang, names]) => `\t${lang}: [${names.join(", ")}],`),
		"} as Record<string, Record<string, string>[]>;",
		"",
	];
	await writeIfChanged(generatedPath("i18n.ts"), lines.join("\n"));
	console.log(
		`[gen_modules] i18n.ts → ${files.length} catalog(s) in ${byLang.size} language(s)`,
	);
}

/** generated/migrations.ts: every server/core/migrations/*.sql file inlined as name→SQL, in file-name order. */
async function buildMigrationsManifest(): Promise<void> {
	const files = await scanSorted(`${MIGRATIONS_DIR}/*.sql`);
	const lines = [
		"// AUTO-GENERATED by scripts/gen_modules.ts — do not edit.",
		`// ${MIGRATIONS_DIR}/*.sql inlined as name → SQL text, for the compiled binaries.`,
		"export default {",
		// Keys are the file names themselves: schema_migrations tracks them
		// verbatim, so manifest entries must match what a source run recorded.
		...(await Promise.all(
			files.map(async (path) => {
				const name = path.split("/").pop()!;
				const sql = await Bun.file(
					new URL(`../${path}`, import.meta.url),
				).text();
				return `\t${JSON.stringify(name)}: ${JSON.stringify(sql)},`;
			}),
		)),
		"} as Record<string, string>;",
		"",
	];
	await writeIfChanged(generatedPath("migrations.ts"), lines.join("\n"));
	console.log(`[gen_modules] migrations.ts → ${files.length} migration(s)`);
}

/** generated/pipelines.ts: every pipeline/** file inlined as relative path→text, in path order. A bare compiled binary carries no `app/pipeline/` tree beside it, so the encoder module seeds the user's pipelines dir from this manifest on first run. */
async function buildPipelinesManifest(): Promise<void> {
	const files = await scanSorted(`${PIPELINES_DIR}/**`);
	const lines = [
		"// AUTO-GENERATED by scripts/gen_modules.ts — do not edit.",
		`// ${PIPELINES_DIR}/** inlined as relative path → pipeline text, for the bare compiled binaries.`,
		"export default {",
		...(await Promise.all(
			files.map(async (path) => {
				const rel = path.slice(PIPELINES_DIR.length + 1);
				const text = await Bun.file(
					new URL(`../${path}`, import.meta.url),
				).text();
				return `\t${JSON.stringify(rel)}: ${JSON.stringify(text)},`;
			}),
		)),
		"} as Record<string, string>;",
		"",
	];
	await writeIfChanged(generatedPath("pipelines.ts"), lines.join("\n"));
	console.log(`[gen_modules] pipelines.ts → ${files.length} pipeline(s)`);
}

/** generated/version.ts: the package.json version (the UI footer; keeps package.json out of the bundle). */
async function buildVersion(): Promise<void> {
	const { version } = (await Bun.file(
		new URL("../package.json", import.meta.url),
	).json()) as {
		version: string;
	};
	await writeIfChanged(
		generatedPath("version.ts"),
		[
			"// AUTO-GENERATED by scripts/gen_modules.ts — do not edit.",
			`export const APP_VERSION = ${JSON.stringify(version)};`,
			"",
		].join("\n"),
	);
}

await Promise.all([
	buildVersion(),
	buildI18nManifest(),
	buildRolesManifest(),
	buildRoleAssetManifest("icon"),
	buildRoleAssetManifest("diagram"),
	buildModuleIconManifest(),
	buildMigrationsManifest(),
	buildPipelinesManifest(),
	buildManifest({
		outFile: generatedPath("modules.frontend.ts"),
		file: "frontend.tsx",
		variable: "m",
		roots: [DEVICE_MODULE_ROOT],
		purpose: "browser registrations from device modules",
	}),
	buildManifest({
		outFile: generatedPath("widgets.frontend.ts"),
		file: "frontend.tsx",
		variable: "w",
		roots: MODULE_ROOTS.filter((root) => root !== DEVICE_MODULE_ROOT),
		purpose: "browser registrations loaded by dashboards only",
	}),
	buildManifest({
		outFile: generatedPath("modules.setup.ts"),
		file: "setup.tsx",
		variable: "s",
		roots: [DEVICE_MODULE_ROOT],
		keyByModule: true,
		purpose: "setup contributions without importing device cards",
	}),
	buildManifest({
		outFile: generatedPath("modules.settings.ts"),
		file: "settings.tsx",
		variable: "s",
		purpose:
			"one static import per <root>/<id>/settings.tsx; the settings framework registers each module's settings card from this manifest",
	}),
	buildManifest({
		outFile: generatedPath("overlay_schemas.ts"),
		file: "overlay_schema.ts",
		variable: "o",
		purpose:
			"one static import per <root>/<id>/overlay_schema.ts; the overlay scene validator resolves element types through these",
	}),
	buildManifest({
		outFile: generatedPath("overlay_elements.ts"),
		file: "overlay_elements.tsx",
		variable: "e",
		purpose:
			"one static import per <root>/<id>/overlay_elements.tsx; the overlay editor and runtime render elements through these",
	}),
	buildManifest({
		outFile: generatedPath("modules.backend.ts"),
		file: "backend.ts",
		variable: "b",
		purpose:
			"one static import per <root>/<id>/backend.ts for the compiled binaries (bun build --compile), where the runtime scan cannot reach disk",
	}),
]);
