/** @jsx m */
/* The templates editor: the overlay HTML templates (assets/overlay_templates)
 * as a two-pane page — the template list on the left, and for the selected
 * template an HTML editor, the :root CSS-variable knobs, the data-bind slot
 * fields and a live preview (an iframe fed with the document the runtime
 * would bake). Saving writes the file; the control server serves the same
 * directory, so the template is live for OBS with no reload.
 *
 * The list pane lives here; the editor pane is template_editor.tsx and the
 * state + API are template_store.ts. The HTML textarea is the source of
 * truth: the variables and bindings panels are editing sugar on it — a knob
 * change rewrites the document (the :root value / the slot's default text),
 * and a document change re-derives the knobs, keeping the values of the
 * survivors. */

import { Badge, Button, Card, EmptyState, Page, Toast } from "@ui/components/";
import { inputValue } from "@ui/dom";
import { i18nReady, t } from "@ui/i18n";
import { mountPage } from "@ui/util";
import m from "mithril";
import { ServerNav } from "../../../shell/nav";
import { EditorPane } from "./template_editor";
import {
	createBox,
	editor,
	list,
	refreshList,
	select,
	startCreate,
	toast,
} from "./template_store";

/** The list pane: the templates with their contract status + the create row. */
function ListPane() {
	return (
		<Card
			class="tpl-list-card"
			title={t("mgmt.templates")}
			headActions={
				<Button
					label={t("tpl.new")}
					onclick={() => {
						createBox.open = !createBox.open;
						m.redraw();
					}}
				/>
			}
		>
			{createBox.open && (
				<form
					class="tpl-create"
					onsubmit={(e: Event) => {
						e.preventDefault();
						void startCreate();
					}}
				>
					<input
						class="tpl-create-input"
						placeholder={t("tpl.new_id")}
						value={createBox.id}
						oninput={(ev: Event) => {
							createBox.id = inputValue(ev);
							m.redraw();
						}}
						onkeydown={(ev: KeyboardEvent) => {
							if (ev.key === "Escape") {
								createBox.open = false;
								createBox.id = "";
								m.redraw();
							}
						}}
						autofocus
					/>
					<Button type="submit" label={t("tpl.create")} />
				</form>
			)}
			{list.loading ? (
				<p class="muted">{t("mgmt.loading")}</p>
			) : list.items === null ? null : list.items.length === 0 ? (
				<EmptyState message={t("tpl.empty")} />
			) : (
				<div class="tpl-list">
					{list.items.map((item) => (
						<button
							key={item.id}
							type="button"
							class={
								editor.id === item.id ? "tpl-list-row active" : "tpl-list-row"
							}
							aria-pressed={editor.id === item.id}
							onclick={() => {
								void select(item.id);
							}}
						>
							<span class="tpl-list-id">{item.id}</span>
							{item.valid ? null : <Badge text={t("tpl.invalid")} kind="off" />}
						</button>
					))}
				</div>
			)}
		</Card>
	);
}

const App: m.Component = {
	oncreate() {
		void refreshList();
	},
	view: () => (
		<Page nav={<ServerNav active="templates" />}>
			<div class="tpl-layout">
				{ListPane()}
				{EditorPane()}
			</div>
			<Toast message={toast.message} />
		</Page>
	),
};

void mountPage(() => t("tpl.title"), App);
void i18nReady.then(() => m.redraw());
