import { describe, expect, spyOn, test } from "bun:test";
import m from "mithril";

// Settings cards import the browser i18n module, which touches document/window
// at import time — stub minimal globals before the dynamic import.
(globalThis as Record<string, unknown>).document = { documentElement: {} };
(globalThis as Record<string, unknown>).window = {
	location: { origin: "http://localhost" },
};

const { default: SETTINGS_MANIFEST } = await import(
	"../generated/modules.settings"
);

import type {
	ModuleContext,
	ModuleDef,
} from "../shared/contracts/frontend_module";

spyOn(m, "redraw").mockImplementation((() => {}) as typeof m.redraw);

const defs = SETTINGS_MANIFEST as unknown as ModuleDef[];

const ctx = (modules: Record<string, unknown>): ModuleContext =>
	({
		rpc: { on: () => () => {}, call: async () => ({}) },
		role: "encoder",
		settings: { role: "encoder", modules: {} },
		modules,
		message: "",
		busy: false,
		note: () => {},
		setModules: () => {},
		run: async (call: () => Promise<unknown>) => call(),
	}) as unknown as ModuleContext;

// Mithril 2.3 throws while building a vnode whose children mix keyed and
// unkeyed vnodes, so rendering each card headlessly catches it.
describe("settings cards", () => {
	test("the manifest registers settings cards", () => {
		expect(defs.length).toBeGreaterThan(0);
	});

	for (const def of defs) {
		test(`${def.id} renders without a mixed-key fragment`, () => {
			const c = ctx({ [def.id]: {} });
			def.refresh?.(c);
			expect(() => def.render(c)).not.toThrow();
		});
	}

	test("ssh and wifi have no card of their own: they render inside their Edit dialogs", async () => {
		const modules = await import("../client/frontend/modules");
		const rpc = { on: () => () => {}, call: async () => ({}) };
		modules.bind(rpc as never);
		modules.refreshDevice({
			settings: { role: "encoder" } as never,
			modules: Object.fromEntries(defs.map((d) => [d.id, {}])) as never,
			role: "encoder",
		});
		const keys = modules
			.renderModuleCards()
			.map((v) => (v as { key?: unknown } | null)?.key);
		expect(keys).not.toContain("wifi");
		expect(keys).not.toContain("ssh");
		expect(modules.renderEditPanel("wifi", {})).not.toBeNull();
		expect(modules.renderEditPanel("ssh", {})).not.toBeNull();
	});
});
