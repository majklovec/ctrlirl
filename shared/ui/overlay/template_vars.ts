export type RootVar = [name: string, value: string];

const ROOT_RE = /:root\s*\{([\s\S]*?)\}/;
const VAR_NAME_RE = /^--[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/;
const BIND_RE = /\bdata-bind="([^"]+)"/g;

/** Read valid custom properties from the first CSS `:root` block. */
export function parseRootVars(css: string): RootVar[] {
	const block = ROOT_RE.exec(css.replace(/\/\*[\s\S]*?\*\//g, ""))?.[1];
	if (block === undefined) return [];
	const out: RootVar[] = [];
	for (const part of block.split(";")) {
		const idx = part.indexOf(":");
		if (idx < 0) continue;
		const name = part.slice(0, idx).trim();
		const value = part.slice(idx + 1).trim();
		if (VAR_NAME_RE.test(name) && value !== "") out.push([name, value]);
	}
	return out;
}

/** Read data-bind slot names in first-seen order, with duplicates removed. */
export function parseBinds(markup: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const match of markup.matchAll(BIND_RE)) {
		if (!seen.has(match[1])) {
			seen.add(match[1]);
			out.push(match[1]);
		}
	}
	return out;
}
