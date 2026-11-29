import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type m from "mithril";
import type { OverlayElement } from "../shared/ui/overlay/element";
import { installDom, type TestWindow } from "./fixtures/dom";

/*
 * DOM-level test of the `:root`-driven inspector: mounts the REAL edit form
 * (the browser half, happy-dom as the DOM) against a corner_brackets element
 * and verifies that
 *   1. one field appears per `:root` variable of the template's <style>
 *      (fetched through the same code path as the render — a stubbed
 *      `fetch` serving the on-disk bytes),
 *   2. the control shape follows the fallback's (color / number / text),
 *   3. editing a field writes the override into `props.vars`, and editing it
 *      back to the `:root` default DROPS the override.
 *
 * The heavy UI leaves the form imports (i18n, the icon registry, the asset
 * picker) are stubbed through a test-scoped plugin — the form under test only
 * needs bindField's labelled rows.
 */

// The form's heavier imports (i18n, the icon registry, the asset picker)
// load fine under a plain import — i18n resolves to its key when no catalog
// is initialised and nothing touches the DOM at module scope. Stubbing them
// through a Bun.plugin is NOT an option here: bun test shares globalThis AND
// the module cache across concurrently-run test files, and a file-scoped
// transform leaks into them, quietly dropping their test registrations.

type Mutate = (fn: (el: OverlayElement) => void) => void;

let win: TestWindow;
let restoreDom: (() => void) | undefined;
let previousFetch: typeof fetch | undefined;
let mithril: typeof import("mithril");
let getRoot: () => HTMLElement;
let formFor: (el: OverlayElement, mutate: Mutate) => { root: HTMLElement };

// bun test shares globalThis across test files: the DOM globals AND THE
// FETCH STUB set below must be restored afterwards — a leaked fake fetch
// breaks the real-server tests in other files.
afterAll(() => {
	if (previousFetch) globalThis.fetch = previousFetch;
	restoreDom?.();
});

// Serve the template bytes the way the control server's static route does.
const PUBLIC_TEMPLATES = new URL(
	"../assets/overlay_templates/",
	import.meta.url,
);
const fetchBytes = (url: string): string => {
	const path = new URL(url, "http://x/").pathname;
	// the server's auto-discovery route, not a static file: one entry per
	// on-disk `*.html` template file (id = filename minus the extension)
	if (path === "/overlay_templates/_catalog.json")
		return JSON.stringify(
			readdirSync(fileURLToPath(PUBLIC_TEMPLATES), { withFileTypes: true })
				.filter((e) => e.isFile() && e.name.endsWith(".html"))
				.map((e) => e.name.slice(0, -".html".length))
				.sort(),
		);
	return readFileSync(
		fileURLToPath(
			new URL(path.replace(/^\/overlay_templates\//, ""), PUBLIC_TEMPLATES),
		),
		"utf8",
	);
};

beforeAll(async () => {
	({ window: win, restore: restoreDom } = installDom());
	// the element host and the var-field loader both ride global fetch;
	// everything else delegates to the REAL fetch (other files'
	// real-server tests run concurrently against this shared global)
	const realFetch = globalThis.fetch;
	previousFetch = realFetch;
	globalThis.fetch = Object.assign((url: RequestInfo | URL, init?: RequestInit) => {
		const path =
			typeof url === "string" ? url : url instanceof URL ? url.pathname : "";
		if (!path.startsWith("/overlay_templates/")) return realFetch(url, init);
		return Promise.resolve(new Response(fetchBytes(path)));
	}, { preconnect: realFetch.preconnect });

	const { default: elements } = await import(
		"../server/pages/overlays/modules/overlay_elements/elements/templates/overlay_elements"
	);
	mithril = (await import("mithril")).default;
	getRoot = () => {
		const el = win.document.createElement("div");
		win.document.body.appendChild(el);
		return el;
	};
	// Mount the real edit form; the view closure re-runs on every redraw
	// so the fields read the CURRENT props (a mutate then a m.redraw).
	formFor = (el, mutate) => {
		const root = getRoot();
		const def = elements[0];
		mithril.mount(root, {
			view: () =>
				def.editForm({
					element: el,
					mutate,
					variables: [],
				}) as m.Vnode,
		});
		return { root };
	};
}, 15000);

/** Poll until `fn` holds (the fetch + m.redraw are both async). */
async function until(fn: () => boolean, ms = 5000): Promise<void> {
	const end = Date.now() + ms;
	while (!fn()) {
		if (Date.now() > end)
			throw new Error("timed out waiting for the form to settle");
		await new Promise((r) => setTimeout(r, 10));
	}
}

/** The labelled field rows of the mounted form (`input` = the first
 * control, `inputs` = every control — the colour-with-alpha field has two). */
function fields(root: HTMLElement): Array<{
	label: string;
	input: HTMLInputElement | null;
	inputs: HTMLInputElement[];
}> {
	return [...root.querySelectorAll(".ov-field")].map((f) => ({
		label: (f.querySelector(".ov-lbl")?.textContent ?? "").trim(),
		input: f.querySelector("input") as HTMLInputElement | null,
		inputs: [...f.querySelectorAll("input")] as HTMLInputElement[],
	}));
}

function input(el: HTMLInputElement, value: string): void {
	el.value = value;
	el.dispatchEvent(new win.Event("input", { bubbles: true }));
}

describe("overlay_templates: the :root-driven inspector", () => {
	test("one field per :root variable, shaped by the fallback, writing props.vars", async () => {
		const el: OverlayElement = {
			id: "el-1",
			name: "Corner brackets",
			type: "html_template",
			visible: true,
			locked: false,
			parentId: null,
			transform: {
				x: 0,
				y: 0,
				width: 800,
				height: 600,
				rotation: 0,
				opacity: 1,
			},
			bindings: {},
			props: { templateId: "corner_brackets", vars: {} },
		};
		// like the real editor: a mutate is followed by a redraw, so the
		// re-rendered controls read the CURRENT props (the colour/alpha
		// pair's handlers both close over the rendered value)
		const mutate: Mutate = (fn) => {
			fn(el);
			mithril.redraw();
		};
		const { root } = formFor(el, mutate);

		// the var fields' labels are name-derived (`--accent` → `Accent` …)
		const VAR_LABELS = new Set(["Accent", "Corner glow", "Padding"]);

		// before the css bytes arrive the var section is empty (by design)
		expect(fields(root).some((f) => VAR_LABELS.has(f.label))).toBe(false);

		// the fetch resolves → m.redraw → one field per corner_brackets :root var
		await until(() => fields(root).some((f) => f.label === "Accent"));
		const byLabel = Object.fromEntries(
			fields(root)
				.filter((f) => VAR_LABELS.has(f.label))
				.map((f) => [f.label, f.input]),
		);
		expect(Object.keys(byLabel).sort()).toEqual([
			"Accent",
			"Corner glow",
			"Padding",
		]);

		// control shape follows the :root fallback:
		//   #6c5ce7 → colour picker,  24px → number (px),
		//   rgba(…) → colour picker + alpha slider
		expect(byLabel["Accent"]?.type).toBe("color");
		expect(byLabel["Accent"]?.value).toBe("#6c5ce7");
		expect(byLabel["Padding"]?.type).toBe("number");
		expect(byLabel["Padding"]?.value).toBe("24");
		const glowInputs = fields(root).find(
			(f) => f.label === "Corner glow",
		)!.inputs;
		expect(byLabel["Corner glow"]?.type).toBe("color");
		expect(byLabel["Corner glow"]?.value).toBe("#6c5ce7");
		expect(glowInputs[1]?.type).toBe("range");
		expect(glowInputs[1]?.value).toBe("0.4");

		// edit a control, then let the redraw land so the re-rendered
		// handlers close over the CURRENT props again
		const step = async (inp: HTMLInputElement, v: string) => {
			input(inp, v);
			await new Promise((r) => setTimeout(r, 0));
		};

		// editing writes the (raw --name) override into props.vars
		await step(byLabel["Accent"]!, "#ff0000");
		expect(el.props.vars).toEqual({ "--accent": "#ff0000" });
		await step(byLabel["Padding"]!, "40");
		expect(el.props.vars).toEqual({
			"--accent": "#ff0000",
			"--padding": "40px",
		});
		// the colour-with-alpha control writes the fallback's own shape,
		// keeping the other control's value (colour edits keep the alpha)
		await step(glowInputs[0]!, "#000000");
		expect(el.props.vars).toHaveProperty("--corner-glow", "rgba(0, 0, 0, 0.4)");
		await step(glowInputs[1]!, "0.9");
		expect(el.props.vars).toEqual({
			"--accent": "#ff0000",
			"--corner-glow": "rgba(0, 0, 0, 0.9)",
			"--padding": "40px",
		});

		// editing back to the :root default DROPS the override
		await step(byLabel["Accent"]!, "#6c5ce7");
		expect(el.props.vars).not.toHaveProperty("--accent");
		// … and so does the glow, once both controls land on the fallback
		await step(glowInputs[1]!, "0.4");
		expect(el.props.vars).toHaveProperty("--corner-glow", "rgba(0, 0, 0, 0.4)");
		await step(glowInputs[0]!, "#6c5ce7");
		expect(el.props.vars).not.toHaveProperty("--corner-glow");
		expect(el.props.vars).toEqual({ "--padding": "40px" });
	});

});
