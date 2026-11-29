/**
 * Universal settings module framework.
 *
 * Each device module (encoder, obs, ...) provides a
 * modules/<id>/settings.tsx that default-exports a ModuleDef owning its own
 * card body, visibility rules and configuration parameters. The framework
 * registers every def from the build-time manifest
 * (generated/modules.settings.ts, one import per settings.tsx) — the core
 * names no module by id. It provides shared per-module state (busy flag,
 * status message), an RPC runner that routes errors into the module's status
 * line, and the Card shell.
 */

import { Card } from "@ui/components/";
import { t } from "@ui/i18n";
import type { RpcClient } from "@ui/services/rpc";
import m from "mithril";
import SETTINGS_MANIFEST from "../../generated/modules.settings";
import type {
	ModuleContext,
	ModuleDef,
} from "../../shared/contracts/frontend_module";
import type { ModulesView, Settings } from "../../shared/contracts/wire";
import { registerLogWording } from "../../shared/log_messages";
import { errorMessage } from "../../shared/util";

export type {
	ModuleContext,
	ModuleDef,
} from "../../shared/contracts/frontend_module";

interface moduleState {
	message: string;
	busy: boolean;
}

const registered: ModuleDef[] = [];
const states = new Map<string, moduleState>();

const device = {
	rpc: undefined as RpcClient | undefined,
	role: "" as string,
	settings: undefined as Settings | undefined,
	modules: {} as ModulesView,
};

export function registerModule(def: ModuleDef): void {
	if (states.has(def.id)) {
		throw new Error(`Settings module "${def.id}" is already registered`);
	}
	states.set(def.id, { message: "", busy: false });
	registered.push(def);
	// Browser-side log wording (settings-only modules have no frontend.tsx
	// registration to carry it).
	if (def.log) registerLogWording(def.log);
}

/**
 * Register every settings card found in the build-time manifest (one static
 * import per modules/<id>/settings.tsx, emitted by scripts/gen_modules.ts).
 * The core names no module by id — adding a module with a settings.tsx
 * registers it here automatically (regeneration happens before the bundle).
 */
for (const def of SETTINGS_MANIFEST as unknown as ModuleDef[]) {
	if (def && typeof def.id === "string" && typeof def.render === "function")
		registerModule(def);
}

/** Bind the RPC client for all registered modules. */
export function bind(rpc: RpcClient): void {
	device.rpc = rpc;
}

/** Push fresh server data into the framework and refresh every module. */
export function refreshDevice(input: {
	settings: Settings;
	modules: ModulesView;
	/** The draft role from the device settings form (live preview). */
	role: string;
}): void {
	device.settings = input.settings;
	device.modules = input.modules;
	device.role = input.role;
	for (const def of registered) {
		const ctx = contextFor(def);
		// Only refresh modules that will actually render; a hidden module's
		// draft is irrelevant and its refresh may assume a module view that
		// does not exist for this role (e.g. obs on the encoder role).
		if (!def.visible(ctx)) continue;
		def.refresh?.(ctx);
	}
	m.redraw();
}

export function setModules(modules: ModulesView): void {
	device.modules = modules;
	m.redraw();
}

/** Update the draft role from the device settings form (live visibility). */
export function setDraftRole(role: string): void {
	device.role = role;
	m.redraw();
}

function stateFor(def: ModuleDef): moduleState {
	const st = states.get(def.id);
	if (st === undefined) {
		throw new Error(`No state for settings module "${def.id}"`);
	}
	return st;
}

function contextFor(def: ModuleDef): ModuleContext {
	const st = stateFor(def);
	const rpc = device.rpc;
	const settings = device.settings;
	if (rpc === undefined || settings === undefined) {
		throw new Error("Settings modules are not ready");
	}
	return {
		rpc,
		role: device.role,
		settings,
		modules: device.modules,
		message: st.message,
		busy: st.busy,
		note: (message: string) => {
			st.message = message;
			m.redraw();
		},
		setModules,
		run: (call) => runFor(st, call),
	};
}

async function runFor<T>(st: moduleState, call: () => Promise<T>): Promise<T> {
	st.busy = true;
	st.message = "";
	m.redraw();
	try {
		return await call();
	} catch (err) {
		st.message = errorMessage(err);
		throw err;
	} finally {
		st.busy = false;
		m.redraw();
	}
}

/** Cards for all visible modules, or [] before the first load. */
export function renderModuleCards(): Array<m.Vnode | null> {
	if (device.rpc === undefined || device.settings === undefined) {
		return [];
	}
	return registered.flatMap((def) => {
		if (def.editPanel) return [];
		const ctx = contextFor(def);
		if (!def.visible(ctx)) {
			return [];
		}
		if (def.selfCards) {
			// The module renders its own titled Card elements. Bundle the cards
			// and the optional status line into ONE keyed fragment — returning
			// [fragment, statusLine?] would put a `null` hole (when the message
			// is empty) next to the keyed fragment, and a fragment mixing keyed
			// vnodes with a `null` throws in Mithril 2.3 ("In fragments, vnodes
			// must either all have keys or none have keys"). Nesting the status
			// line inside the fragment keeps the page fragment uniformly keyed.
			return [
				m.fragment(
					{ key: def.id },
					[
						def.render(ctx),
						ctx.message === ""
							? null
							: <p class="muted" role="status">{ctx.message}</p>,
					] as m.ChildArrayOrPrimitive,
				),
			] as unknown as (m.Vnode | null)[];
		}
		return [
			<Card title={t(def.titleKey)} key={def.id}>
				{def.render(ctx)}
				{ctx.message === "" ? null : (
					<p class="muted" role="status">
						{ctx.message}
					</p>
				)}
			</Card>,
		];
	});
}

/**
 * The `editPanel` contribution of module `id` for its Edit dialog (null when
 * the module has none or the page is not loaded). `draft` is the dialog's
 * form values, so the panel can fill fields (e.g. pick a scanned network).
 */
export function renderEditPanel(
	id: string,
	draft: Record<string, unknown>,
): m.Children {
	const def = registered.find((d) => d.editPanel && d.id === id);
	if (!def || device.rpc === undefined || device.settings === undefined)
		return null;
	const ctx: ModuleContext = { ...contextFor(def), draft };
	return (
		<div class="mp-extra">
			{def.render(ctx)}
			{ctx.message === "" ? null : (
				<p class="muted" role="status">
					{ctx.message}
				</p>
			)}
		</div>
	);
}
