/*
 * The embedded pipeline manifest (generated/pipelines.ts) must mirror the
 * repo's pipeline/ tree exactly: a bare compiled binary (no app/pipeline
 * tree beside it) seeds the user's pipelines dir from the manifest alone.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pipelinesManifest from "../generated/pipelines";

const root = join(import.meta.dir, "..");

const walk = (dir: string, prefix = ""): string[] =>
	readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
		entry.isDirectory()
			? walk(join(dir, entry.name), `${prefix}${entry.name}/`)
			: [`${prefix}${entry.name}`],
	);

test("the embedded manifest mirrors the pipeline/ tree exactly", () => {
	const diskFiles = walk(join(root, "pipeline")).sort();
	expect(Object.keys(pipelinesManifest).sort()).toEqual(diskFiles);
	for (const rel of diskFiles)
		expect(pipelinesManifest[rel], rel).toBe(
			readFileSync(join(root, "pipeline", rel), "utf8"),
		);
});
