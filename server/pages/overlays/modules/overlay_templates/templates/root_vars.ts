/*
 * The `:root` variable reader: turns a template's stylesheet into the
 * ordered list of custom properties it declares (name + fallback value).
 * The inspector renders one editable field per entry (element.tsx); the
 * fallback is what the render shows while the element has no override —
 * the scoped stylesheet collapses `:root` onto the wrapper class and the
 * per-element overrides ride the wrapper's inline style.
 *
 * PURE on purpose (no DOM): unit-testable and reusable by a future server
 * renderer. The template contract (css_scope) guarantees `:root` appears
 * as a standalone selector, so the first `:root { … }` block is the one.
 */

import { parseRootVars } from "@ui/overlay/template_vars";

export { parseRootVars };
export type { RootVar } from "@ui/overlay/template_vars";

/**
 * The human label for a declared custom property — the name without the
 * `--` prefix, its `-`/`_` separators become spaces and only the first
 * letter is capitalised: `--corner-glow` → `Corner glow`. A blank result
 * (e.g. `--`) falls back to the raw name.
 */
export function rootVarLabel(name: string): string {
	const label = name.replace(/^--/, "").replace(/[-_]+/g, " ").trim();
	if (label === "") return name;
	return label[0].toUpperCase() + label.slice(1);
}
