import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModuleCtx } from "../provider";

/** Recursively list the files under `dir` as `/`-separated paths relative
 * to it (the install providers compare the stage tree against the recorded
 * one). An unreadable directory contributes nothing, never throws. */
export async function walkFiles(dir: string): Promise<string[]> {
	const out: string[] = [];
	const walk = async (d: string, rel: string): Promise<void> => {
		const entries = await readdir(d, { withFileTypes: true }).catch(
			(): [] => [],
		);
		for (const e of entries) {
			const subRel = rel ? `${rel}/${e.name}` : e.name;
			if (e.isDirectory()) await walk(join(d, e.name), subRel);
			else out.push(subRel);
		}
	};
	await walk(dir, "");
	return out;
}

/** Walk the staged overlay tree in sorted order, handing each file's
 * stage-relative path, host-relative path (`/<rel>`) and content to `fn` —
 * the stage read loop both the real overlay provider and the fake one
 * iterate over. */
export async function forEachStagedOverlayFile(
	ctx: ModuleCtx,
	fn: (hostRel: string, content: string, rel: string) => Promise<void>,
): Promise<void> {
	const stage = join(ctx.opts.installDir, "overlay");
	for (const rel of (await walkFiles(stage)).sort()) {
		const content = await readFile(join(stage, rel), "utf8");
		await fn(`/${rel}`, content, rel);
	}
}
