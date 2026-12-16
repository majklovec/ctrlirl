/*
 * The web UI's Modules panel — the post-setup enable/disable/edit path (the
 * rev. 2 deliverable). A single Card listing every module the active role
 * serves (required + optional), each with a leading enable toggle (coloured by
 * the dependency preflight), and an Edit button that opens a schema-driven config form
 * built from the module's `configFields` (via `modules.info`).
 *
 * Secrets are write-only: the stored secret never comes back (the device
 * masks it as `configured`), so the form starts empty and a blank password on
 * save keeps the existing one. Nothing here names a module — every row is
 * driven by the `modules.info` payload.
 */
import "./module_panel.css";
import moduleIcons from "../../generated/module_icons";
import { Badge, Button, Card, DynamicForm, Modal } from "@ui/components/";
import { t } from "@ui/i18n";
import type { RpcClient } from "@ui/services/rpc";
import m from "mithril";
import type { ModuleInfoField, ModuleInfoView } from "@shared/contracts/wire";
import type {
	FieldSchema,
	FormSchema,
} from "@shared/ui/components/dynamic_form";
import { errorMessage } from "@shared/util";

const panelState = {
	rpc: undefined as RpcClient | undefined,
	infos: [] as ModuleInfoView[],
	loaded: false,
	editing: null as ModuleInfoView | null,
	draft: {} as Record<string, unknown>,
	message: "",
	saving: false,
	/** When set, the panel is locked (a device-wide install is running): the
	 *  list is blurred under a timer overlay and toggles / Edit are disabled. */
	locked: false,
	busySince: 0,
};

function relock(): void {
	panelState.locked = false;
	m.redraw();
}

/** Renders a module's Edit-dialog extras (injected by the settings page). */
type EditPanelRenderer = (
	id: string,
	draft: Record<string, unknown>,
) => m.Children;
let editPanel: EditPanelRenderer = () => null;

export function bindPanel(rpc: RpcClient, renderer?: EditPanelRenderer): void {
	panelState.rpc = rpc;
	if (renderer) editPanel = renderer;
}

/**
 * Lock the panel while the device applies its install (a role change): the
 * list is blurred under a timer overlay and the enable toggles / Edit buttons
 * are disabled. Pass `null` to release.
 */
export function setPanelLock(locked: number | boolean | null): void {
	panelState.locked = locked !== null;
	panelState.busySince =
		typeof locked === "number" ? locked : locked === null ? 0 : Date.now();
	m.redraw();
}

/** `mm:ss` elapsed since `since` (the overlay's running timer). */
function elapsed(since: number): string {
	const total = Math.max(0, Math.floor((Date.now() - since) / 1000));
	const mm = String(Math.floor(total / 60)).padStart(2, "0");
	const ss = String(total % 60).padStart(2, "0");
	return `${mm}:${ss}`;
}

/** The busy overlay: spinner, elapsed timer and the apply hint. */
function BusyOverlay(): m.Vnode {
	return (
		<div class="mp-busy-overlay" role="status">
			<span class="mp-spinner" aria-hidden="true" />
			<span class="mp-timer">{elapsed(panelState.busySince)}</span>
			<span class="muted">{t("setup.install_wait")}</span>
		</div>
	);
}

/** Fetch `modules.info` (role rows + fields + dependency preflight). */
async function loadPanel(): Promise<void> {
	const rpc = panelState.rpc;
	if (rpc === undefined) return;
	try {
		const res = await rpc.call<{ modules: ModuleInfoView[] }>("modules.info");
		panelState.infos = res.modules ?? [];
		panelState.loaded = true;
		if (panelState.locked) relock();
	} catch {
		// The panel degrades to "not loaded"; the device card's retry covers the link flap.
	} finally {
		m.redraw();
	}
}

export { loadPanel };

const titleOf = (info: ModuleInfoView): string =>
	info.titleKey ? t(info.titleKey) : info.title;

/** The module's pictogram (client/modules/<id>/icon.svg via the generated
 * manifest); data-driven, so nothing here names a module. */
const moduleIconsById = new Map(Object.entries(moduleIcons));
const moduleIcon = (info: ModuleInfoView): m.Vnode | null => {
	const src = moduleIconsById.get(info.id);
	return src ? m("img", { class: "module-icon", src, alt: "" }) : null;
};

const depsState = (info: ModuleInfoView): "ok" | "bad" | "na" =>
	info.deps === undefined ? "na" : info.deps.ok ? "ok" : "bad";

const depsTitle = (info: ModuleInfoView): string => {
	const st = depsState(info);
	if (st === "ok") return t("set.mod_deps_ok");
	if (st === "bad")
		return info.deps?.messageKey
			? t(info.deps.messageKey, info.deps.messageParams)
			: t("set.mod_deps_fail");
	return t("set.mod_deps_na");
};

/**
 * The Edit config form, mounted on its own `document.body` root (the
 * `modal-root` pattern from `confirm.tsx`). It cannot live inside `<Card>`:
 * the card's `backdrop-filter`/`overflow-x`/`container-type` establish a
 * containing block that would confine the modal's `position:fixed` backdrop
 * to the card's box instead of covering the viewport.
 */
const ConfigDialog: m.Component = {
	view: () => {
		const editing = panelState.editing;
		if (editing === null) return null;
		return (
			<Modal title={titleOf(editing)} onClose={closeEdit}>
				<DynamicForm
					schema={schemaFor(editing)}
					value={panelState.draft}
					onChange={(next) => {
						panelState.draft = next;
						m.redraw();
					}}
				/>
				{editPanel(editing.id, panelState.draft)}
				{panelState.message !== "" ? (
					<p class="muted mp-message" role="status">
						{panelState.message}
					</p>
				) : null}
				<div class="mp-actions">
					<Button
						label={t("set.mod_save")}
						type="button"
						disabled={panelState.saving}
						onclick={() => void saveEdit()}
					/>
					<Button
						label={t("set.mod_cancel")}
						type="button"
						disabled={panelState.saving}
						onclick={closeEdit}
					/>
				</div>
			</Modal>
		);
	},
};

/** Lazily mount the dialog root once; reused for the app's lifetime. */
let modalRoot: HTMLElement | null = null;
function ensureModalRoot(): void {
	if (!modalRoot) {
		modalRoot = document.createElement("div");
		modalRoot.className = "modal-root";
		document.body.appendChild(modalRoot);
		m.mount(modalRoot, ConfigDialog);
	}
}

function toFieldSchema(f: ModuleInfoField): FieldSchema {
	const base = { name: f.name, labelKey: f.labelKey };
	switch (f.type) {
		case "boolean":
			return { ...base, type: "checkbox" };
		case "select":
			return {
				...base,
				type: "select",
				options: (f.options ?? []).map(([value, labelKey]) => ({
					value,
					labelKey,
				})),
			};
		case "password":
			return {
				...base,
				type: "password",
				placeholderKey: f.configured ? "set.mod_secret_configured" : undefined,
			};
		case "number":
			return { ...base, type: "number", min: f.min, max: f.max, step: f.step };
		default:
			return { ...base, type: "text", placeholderKey: f.placeholderKey };
	}
}

/** Build a DynamicForm schema from a module's `modules.info` fields (shared by the settings panel and the setup wizard). */
export const schemaFor = (info: ModuleInfoView): FormSchema => ({
	fields: info.fields.map(toFieldSchema),
});

function openEdit(info: ModuleInfoView): void {
	if (panelState.locked) return;
	ensureModalRoot();
	const draft: Record<string, unknown> = {};
	for (const f of info.fields) {
		// A declared default pre-fills the form; otherwise secrets start empty
		// (the stored value is never echoed back) and booleans default off
		// (the device keeps omitted values).
		draft[f.name] =
			f.defaultValue !== undefined
				? f.defaultValue
				: f.type === "boolean"
					? false
					: "";
	}
	panelState.editing = info;
	panelState.draft = draft;
	panelState.message = "";
	m.redraw();
}

function closeEdit(): void {
	panelState.editing = null;
	panelState.draft = {};
	panelState.saving = false;
	m.redraw();
}

/** Build the `modules.configure` payload from the draft: omit blank secrets (keep the stored one). */
function payloadFor(info: ModuleInfoView): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const f of info.fields) {
		const v = panelState.draft[f.name];
		if (f.type === "password" && (v === "" || v === undefined)) continue;
		if (v !== undefined && v !== "") out[f.name] = v;
	}
	return out;
}

async function saveEdit(): Promise<void> {
	const rpc = panelState.rpc;
	const info = panelState.editing;
	if (rpc === undefined || info === null) return;
	panelState.saving = true;
	panelState.message = "";
	m.redraw();
	try {
		await rpc.call("modules.configure", {
			id: info.id,
			config: payloadFor(info),
		});
		closeEdit();
		await loadPanel();
	} catch (error: unknown) {
		panelState.message = errorMessage(error);
		panelState.saving = false;
		m.redraw();
	}
}

async function toggle(info: ModuleInfoView): Promise<void> {
	const rpc = panelState.rpc;
	if (rpc === undefined || panelState.locked) return;
	try {
		// Toggling also installs / uninstalls the module's host rules on the
		// device (can take minutes) — wait as long as the setup wizard.
		await rpc.call(
			info.enabled ? "modules.disable" : "modules.enable",
			{ id: info.id },
			30 * 60 * 1000,
		);
		await loadPanel();
	} catch {
		await loadPanel();
	}
}

function row(info: ModuleInfoView): m.Vnode {
	const st = depsState(info);
	return (
		<div class="mp-row" key={info.id}>
			<label class={`mp-toggle mp-deps-${st}`} title={depsTitle(info)}>
				<input
					type="checkbox"
					checked={info.enabled}
					disabled={panelState.saving || panelState.locked || info.required}
					title={depsTitle(info)}
					onchange={() => void toggle(info)}
				/>
			</label>
			<div class="mp-name">
				{moduleIcon(info)}
				<span class="mp-title">{titleOf(info)}</span>
				{info.required ? (
					<Badge text={t("set.mod_required")} kind="on" />
				) : null}
			</div>
			{info.fields.length > 0 ? (
				// Mithril binds events only for lowercase `on*` attributes (a
				// capitalised `onClick` is spread onto the <button> as an inert
				// DOM property, so the click never fires) — keep it lowercase.
				<Button
					class="mp-edit"
					label={t("set.mod_edit")}
					disabled={panelState.locked}
					onclick={() => openEdit(info)}
				/>
			) : (
				<span />
			)}
		</div>
	);
}

export function modulePanelCard(): m.Vnode {
	const infos = panelState.infos;
	const editing = panelState.editing;
	return (
		<Card key="modules" title={t("set.modules")}>
			<p class="muted">{t("set.modules_desc")}</p>
			{infos.length === 0 ? (
				<p class="muted">{t("set.mod_none")}</p>
			) : (
				<div class="mp-wrap">
					{/* While the device applies an install the list is blurred and
					 * pointer-inert under the timer overlay — see setPanelLock. */}
					<div class={panelState.locked ? "mp-table mp-locked" : "mp-table"}>
						{infos.map(row)}
						{panelState.message !== "" && editing === null ? (
							<p class="muted mp-message" role="status">
								{panelState.message}
							</p>
						) : null}
					</div>
					{panelState.locked ? <BusyOverlay /> : null}
				</div>
			)}
		</Card>
	);
}
