/* The templates editor's state + API, split out of template_list.tsx: the
 * template list, the loaded template (the HTML document is the source of
 * truth), the preview document pipeline and the page's toast slot. The
 * views are template_list.tsx (list pane) and template_editor.tsx. */
import { apiErrorMessage, apiJson } from "@ui/api_client";
import { confirmDialog, useToast } from "@ui/components/";
import { t } from "@ui/i18n";
import m from "mithril";
import {
	buildPreviewDoc,
	defaultBind,
	describeDoc,
	escapeHtml,
	parseBinds,
	parseVars,
} from "./preview";

export interface TemplateSummary {
	id: string;
	name: string;
	size: number;
	updatedAt: number;
	vars: [string, string][];
	binds: string[];
	valid: boolean;
	error?: string;
}

export interface TemplateDetail extends TemplateSummary {
	html: string;
}

export const toast = useToast();

export const list = {
	items: null as TemplateSummary[] | null,
	loading: false,
};

export const editor = {
	open: false,
	id: "",
	html: "",
	vars: {} as Record<string, string>,
	text: {} as Record<string, string>,
	valid: true,
	docError: undefined as string | undefined,
	dirty: false,
	saving: false,
	tab: "html" as "fields" | "html",
};

export const createBox = { open: false, id: "" };

/** The preview frame's box: "fit" fills the pane at 16:9 (like the canvas);
 * unchecked, it renders at the author's w×h — the OBS element's size. */
export const previewSize = { fit: true, w: 640, h: 360 };

let previewDoc = "";

/** The document the preview iframe renders (rebuilt debounced). */
export const getPreviewDoc = (): string => previewDoc;

let previewTimer: number | null = null;

/** Debounce the iframe rebuild: it reloads its document on every change. */
export function schedulePreview(): void {
	if (previewTimer !== null) window.clearTimeout(previewTimer);
	previewTimer = window.setTimeout(() => {
		previewTimer = null;
		previewDoc = buildPreviewDoc({
			html: editor.html,
			vars: editor.vars,
			text: editor.text,
		});
		m.redraw();
	}, 250);
}

export async function refreshList(): Promise<void> {
	list.loading = list.items === null;
	m.redraw();
	const body = await apiJson<{ templates: TemplateSummary[] }>(
		"/api/templates",
	).catch(() => null);
	list.loading = false;
	list.items = body?.templates ?? [];
	m.redraw();
}

/** Load one template into the editor from a fresh detail fetch. */
export function loadDetail(detail: TemplateDetail): void {
	editor.open = true;
	editor.id = detail.id;
	editor.html = detail.html;
	editor.vars = Object.fromEntries(detail.vars);
	editor.text = {};
	for (const slot of detail.binds)
		editor.text[slot] = defaultBind(detail.html, slot);
	const doc = describeDoc(detail.html);
	editor.valid = doc.valid;
	editor.docError = doc.error;
	editor.dirty = false;
	editor.saving = false;
	editor.tab = "html";
	previewDoc = buildPreviewDoc({
		html: editor.html,
		vars: editor.vars,
		text: editor.text,
	});
}

export async function select(id: string): Promise<void> {
	if (editor.open && editor.id !== id && editor.dirty) {
		const ok = await confirmDialog(t("tpl.discard_confirm"), {
			okLabel: t("tpl.discard"),
			danger: true,
		});
		if (!ok) return;
	}
	const body = await apiJson<{ template: TemplateDetail }>(
		`/api/templates/${encodeURIComponent(id)}`,
	).catch(() => null);
	if (body) {
		loadDetail(body.template);
		m.redraw();
	} else {
		toast.show(t("tpl.load_failed"), true);
	}
}

/** The textarea is the source of truth: re-derive the knobs, keeping the
 * current values of the vars/slots that survive the edit. */
export function applyHtml(html: string): void {
	editor.html = html;
	const nextVars: Record<string, string> = {};
	for (const [name, value] of parseVars(html))
		nextVars[name] = editor.vars[name] ?? value;
	const nextText: Record<string, string> = {};
	for (const slot of parseBinds(html))
		nextText[slot] = editor.text[slot] ?? defaultBind(html, slot);
	editor.vars = nextVars;
	editor.text = nextText;
	const doc = describeDoc(html);
	editor.valid = doc.valid;
	editor.docError = doc.error;
	editor.dirty = true;
	schedulePreview();
	m.redraw();
}

/** Rewrite one `:root` entry's value in the document (append when the var
 * was just typed into the CSS). */
export function setVar(name: string, value: string): void {
	editor.vars[name] = value;
	const rootMatch = /:root\s*\{([\s\S]*?)\}/.exec(editor.html);
	if (rootMatch) {
		const open = rootMatch.index + rootMatch[0].indexOf("{") + 1;
		const block = rootMatch[1];
		const declarations = block
			.split(";")
			.map((part) => part.trim())
			.filter((part) => part.length > 0);
		const existing = declarations.findIndex((part) =>
			part.startsWith(`${name}:`),
		);
		const entry = value.length > 0 ? `${name}: ${value}` : "";
		if (existing >= 0) {
			declarations[existing] = entry;
		} else if (entry.length > 0) {
			declarations.push(entry);
		}
		const nextBlock = `${declarations
			.filter((part) => part.length > 0)
			.map((part) => `  ${part};`)
			.join("\n")}\n`;
		editor.html =
			editor.html.slice(0, open) +
			nextBlock +
			editor.html.slice(open + block.length);
		editor.dirty = true;
		schedulePreview();
		m.redraw();
	}
}

/** Rewrite the default text of every element bound to the slot. */
export function setBind(slot: string, value: string): void {
	editor.text[slot] = value;
	const re = new RegExp(
		`(\\bdata-bind="${slot}"[^>]*>)([\\s\\S]*?)(</[a-zA-Z][a-zA-Z0-9]*>)`,
		"g",
	);
	editor.html = editor.html.replace(re, `$1${escapeHtml(value)}$3`);
	editor.dirty = true;
	schedulePreview();
	m.redraw();
}

export async function save(): Promise<void> {
	if (editor.saving || !editor.open) return;
	editor.saving = true;
	m.redraw();
	const body = await apiJson<{ template: TemplateDetail }>(
		`/api/templates/${encodeURIComponent(editor.id)}`,
		{ method: "PUT", body: { html: editor.html } },
	).catch((err: unknown) => {
		toast.show(apiErrorMessage(err), true);
		return null;
	});
	editor.saving = false;
	if (body) {
		loadDetail(body.template);
		editor.dirty = false;
		if (list.items) {
			let idx = list.items.findIndex((s) => s.id === body.template.id);
			if (idx === -1) {
				idx = list.items.length;
				list.items.push(body.template);
			} else {
				list.items[idx] = body.template;
			}
			list.items.sort((a, b) => a.id.localeCompare(b.id));
		}
		toast.show(t("tpl.saved"));
	}
	m.redraw();
}

export async function startCreate(): Promise<void> {
	const id = createBox.id.trim().toLowerCase();
	if (!/^[a-z0-9][a-z0-9_]*$/.test(id)) {
		toast.show(t("tpl.bad_id"), true);
		return;
	}
	const body = await apiJson<{ template: TemplateDetail }>("/api/templates", {
		method: "POST",
		body: { id },
	}).catch((err: unknown) => {
		toast.show(apiErrorMessage(err), true);
		return null;
	});
	if (body) {
		createBox.open = false;
		createBox.id = "";
		await refreshList();
		loadDetail(body.template);
		toast.show(t("tpl.created"));
		m.redraw();
	}
}

export async function remove(): Promise<void> {
	if (!editor.open) return;
	const ok = await confirmDialog(t("tpl.delete_confirm", { id: editor.id }), {
		okLabel: t("tpl.delete"),
		danger: true,
	});
	if (!ok) return;
	const res = await apiJson(`/api/templates/${encodeURIComponent(editor.id)}`, {
		method: "DELETE",
	}).catch((err: unknown) => {
		toast.show(apiErrorMessage(err), true);
		return null;
	});
	if (res) {
		editor.open = false;
		editor.id = "";
		editor.dirty = false;
		previewDoc = "";
		await refreshList();
		toast.show(t("tpl.deleted"));
		m.redraw();
	}
}
