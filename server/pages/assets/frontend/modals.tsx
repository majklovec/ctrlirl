/** @jsx m */
/*
 * The assets manager's floating trash zone and its dialogs (new folder /
 * rename folder). The trash's drag handlers live in assets_dnd.ts.
 */
import { Button, Modal } from "@ui/components/";
import { Icon } from "@ui/components/icons";
import { focusAndSelect, inputValue } from "@ui/dom";
import { t } from "@ui/i18n";
import m from "mithril";
import { trashDropHandlers } from "./assets_dnd";
import {
	createFolder,
	type FolderNode,
	renameFolder,
	state,
} from "./assets_store";

export function trashZone(): m.Vnode {
	return (
		<div
			class={[
				"asset-trash",
				state.dragging ? "armed" : "",
				state.trashOver ? "over" : "",
			]
				.filter(Boolean)
				.join(" ")}
			role="img"
			aria-label={t("assets.trash_drop")}
			title={t("assets.trash_drop")}
			{...trashDropHandlers()}
		>
			<Icon name="delete" class="role-icon" />
		</div>
	);
}

export function openNewFolder(parentId: string): void {
	state.modal = { kind: "newFolder", parentId };
	state.modalValue = "";
	m.redraw();
}

export function openRenameFolder(folder: FolderNode): void {
	state.modal = { kind: "renameFolder", folder };
	state.modalValue = folder.name;
	m.redraw();
}

async function submitNewFolder(): Promise<void> {
	const modal = state.modal;
	if (modal?.kind !== "newFolder") return;
	if (await createFolder(modal.parentId, state.modalValue)) {
		state.modal = null;
		m.redraw();
	}
}

async function submitRenameFolder(): Promise<void> {
	const modal = state.modal;
	if (modal?.kind !== "renameFolder") return;
	if (await renameFolder(modal.folder, state.modalValue)) {
		state.modal = null;
		m.redraw();
	}
}

export function modalView(): m.Vnode | null {
	const modal = state.modal;
	if (!modal) return null;
	const close = () => {
		state.modal = null;
		m.redraw();
	};

	if (modal.kind === "newFolder")
		return (
			<Modal title={t("assets.new_folder")} onClose={close}>
				<label class="muted">
					{t("assets.folder_name")}
					<input
						class="ov-rename"
						value={state.modalValue}
						placeholder={t("assets.folder_name")}
						oninput={(ev: Event) => (state.modalValue = inputValue(ev))}
						onkeydown={(ev: KeyboardEvent) => {
							if (ev.key === "Enter") void submitNewFolder();
							if (ev.key === "Escape") close();
						}}
						oncreate={focusAndSelect}
					/>
				</label>
				<div class="actions">
					<Button label={t("ui.cancel")} onclick={close} />
					<Button
						label={t("tpl.create")}
						disabled={!state.modalValue.trim()}
						onclick={() => void submitNewFolder()}
					/>
				</div>
			</Modal>
		);

	if (modal.kind === "renameFolder")
		return (
			<Modal title={t("assets.rename")} onClose={close}>
				<label class="muted">
					{t("assets.folder_name")}
					<input
						class="ov-rename"
						value={state.modalValue}
						oninput={(ev: Event) => (state.modalValue = inputValue(ev))}
						onkeydown={(ev: KeyboardEvent) => {
							if (ev.key === "Enter") void submitRenameFolder();
							if (ev.key === "Escape") close();
						}}
						oncreate={focusAndSelect}
					/>
				</label>
				<div class="actions">
					<Button label={t("ui.cancel")} onclick={close} />
					<Button
						label={t("assets.save")}
						disabled={!state.modalValue.trim()}
						onclick={() => void submitRenameFolder()}
					/>
				</div>
			</Modal>
		);

	return null;
}
