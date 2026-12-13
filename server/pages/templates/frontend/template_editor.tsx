/** @jsx m */
/* The editor pane of the templates page, split out of template_list.tsx:
 * the container with its tabs, the fields tab (the :root CSS-variable
 * knobs and the data-bind slots), the HTML tab (the highlighted source of
 * truth) and the preview panel. The state and the API live in
 * template_store.ts. */
import { Actions, Button, Card, EmptyState, IconButton } from "@ui/components/";
import { Icon } from "@ui/components/icons";
import { inputChecked, inputValue } from "@ui/dom";
import { t } from "@ui/i18n";
import type { MithrilJSXComponent } from "@ui/jsx";
import m from "mithril";
import { highlightHtml } from "./highlight";
import {
	applyHtml,
	editor,
	getPreviewDoc,
	previewSize,
	remove,
	save,
	setBind,
	setVar,
} from "./template_store";

const Knob = {
	view: ({ attrs: { name, value, onValue } }) => (
		<label class="tpl-knob">
			<span class="tpl-knob-name" title={name}>
				{name}
			</span>
			<input
				class="tpl-knob-input"
				value={value}
				oninput={(ev: Event) => onValue(inputValue(ev))}
			/>
		</label>
	),
} as MithrilJSXComponent<{
	name: string;
	value: string;
	onValue: (v: string) => void;
}>;

/** The fields tab: one knob per :root CSS variable and per data-bind slot. */
function FieldsTab() {
	return (
		<Card class="tpl-fields">
			<div class="tpl-fields-section">
				<h3>{t("tpl.css_vars")}</h3>
				{Object.keys(editor.vars).length === 0 ? (
					<p class="muted">{t("tpl.no_vars")}</p>
				) : (
					Object.entries(editor.vars).map(([name, value]) => (
						<Knob
							key={name}
							name={name}
							value={value}
							onValue={(v) => setVar(name, v)}
						/>
					))
				)}
			</div>
			<div class="tpl-fields-section">
				<h3>{t("tpl.bindings")}</h3>
				{Object.keys(editor.text).length === 0 ? (
					<p class="muted">{t("tpl.no_binds")}</p>
				) : (
					Object.entries(editor.text).map(([slot, value]) => (
						<Knob
							key={slot}
							name={slot}
							value={value}
							onValue={(v) => setBind(slot, v)}
						/>
					))
				)}
			</div>
		</Card>
	);
}

/** The HTML tab: the highlighted source of the template document. */
function HtmlTab() {
	return (
		<div class="tpl-code">
			<div class="tpl-code-area">
				<pre class="tpl-code-hl" aria-hidden="true">
					{m.trust(highlightHtml(editor.html))}
				</pre>
				<textarea
					class="tpl-html"
					wrap="off"
					spellCheck={false}
					value={editor.html}
					placeholder={t("tpl.html")}
					oninput={(ev: Event) => applyHtml(inputValue(ev))}
					onscroll={(ev: Event) => {
						const ta = ev.target as HTMLTextAreaElement;
						const pre = ta.previousElementSibling as HTMLPreElement | null;
						if (pre) {
							pre.scrollTop = ta.scrollTop;
							pre.scrollLeft = ta.scrollLeft;
						}
					}}
					onkeydown={(ev: KeyboardEvent) => {
						if ((ev.metaKey || ev.ctrlKey) && ev.key === "s") {
							ev.preventDefault();
							void save();
						}
					}}
				/>
			</div>
			{!editor.valid && editor.docError && (
				<p class="tpl-doc-error" title={editor.docError}>
					{editor.docError}
				</p>
			)}
		</div>
	);
}

/** The preview panel: the fit/fixed size controls and the sandboxed iframe. */
function PreviewPanel() {
	return (
		<div class="tpl-preview">
			<div class="tpl-preview-head">
				<h3>{t("tpl.preview")}</h3>
				<div class="tpl-preview-size">
					<label class="check">
						<input
							type="checkbox"
							checked={previewSize.fit}
							onchange={(ev: Event) => {
								previewSize.fit = inputChecked(ev);
								m.redraw();
							}}
						/>
						{t("tpl.preview_fit")}
					</label>
					<label class="tpl-size-field">
						{t("tpl.preview_width")}
						<input
							type="number"
							min={1}
							max={4096}
							value={previewSize.w}
							disabled={previewSize.fit}
							oninput={(ev: Event) => {
								const v = Number(inputValue(ev));
								if (Number.isFinite(v) && v >= 1) previewSize.w = Math.round(v);
								m.redraw();
							}}
						/>
					</label>
					<label class="tpl-size-field">
						{t("tpl.preview_height")}
						<input
							type="number"
							min={1}
							max={4096}
							value={previewSize.h}
							disabled={previewSize.fit}
							oninput={(ev: Event) => {
								const v = Number(inputValue(ev));
								if (Number.isFinite(v) && v >= 1) previewSize.h = Math.round(v);
								m.redraw();
							}}
						/>
					</label>
				</div>
			</div>
			<div
				class={
					previewSize.fit ? "tpl-preview-frame" : "tpl-preview-frame fixed"
				}
				style={
					previewSize.fit
						? undefined
						: { width: `${previewSize.w}px`, height: `${previewSize.h}px` }
				}
			>
				<iframe
					class="tpl-preview-doc"
					title={t("tpl.preview")}
					srcdoc={getPreviewDoc()}
					sandbox=""
				/>
			</div>
		</div>
	);
}

/** The editor pane for the selected template. */
export function EditorPane() {
	if (!editor.open)
		return (
			<Card class="tpl-editor-card">
				<EmptyState message={t("tpl.select")} />
			</Card>
		);
	return (
		<Card
			class="tpl-editor-card"
			title={
				<span class="tpl-editor-title">
					{editor.id}
					{editor.dirty && (
						<span class="tpl-dirty" title={t("tpl.unsaved")}>
							{t("tpl.unsaved")}
						</span>
					)}
				</span>
			}
			headActions={
				<Actions>
					<Button
						label={t("ui.save")}
						class="tpl-save"
						disabled={editor.saving || !editor.dirty}
						onclick={() => void save()}
					/>
					<IconButton
						icon={<Icon name="delete" />}
						label={t("tpl.delete")}
						danger
						onclick={() => void remove()}
					/>
				</Actions>
			}
		>
			<div class="tpl-editor-body">
				<div class="tpl-tabs">
					<div class="tpl-tabbar" role="tablist">
						<button
							type="button"
							role="tab"
							class={editor.tab === "fields" ? "tpl-tab active" : "tpl-tab"}
							aria-selected={editor.tab === "fields"}
							onclick={() => {
								editor.tab = "fields";
								m.redraw();
							}}
						>
							{t("tpl.fields")}
						</button>
						<button
							type="button"
							role="tab"
							class={editor.tab === "html" ? "tpl-tab active" : "tpl-tab"}
							aria-selected={editor.tab === "html"}
							onclick={() => {
								editor.tab = "html";
								m.redraw();
							}}
						>
							{t("tpl.html")}
						</button>
					</div>
					{editor.tab === "fields" ? FieldsTab() : HtmlTab()}
				</div>
				{PreviewPanel()}
			</div>
		</Card>
	);
}
