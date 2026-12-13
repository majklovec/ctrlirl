/** @jsx m */
/*
 * The assets manager's files panel: the upload toolbar, the drop zone that
 * accepts browser files and the draggable, renameable file rows. The drag
 * handlers live in assets_dnd.ts, the folder dialogs in modals.tsx.
 */
import {
	Button,
	Card,
	EmptyState,
	IconButton,
	IconLink,
	RowActions,
	Table,
	Toolbar,
} from "@ui/components/";
import { Icon } from "@ui/components/icons";
import { RenameInput } from "@ui/components/rename_input";
import { t } from "@ui/i18n";
import m from "mithril";
import { fileRowDragHandlers, filesDropHandlers } from "./assets_dnd";
import {
	type AssetFile,
	fileIcon,
	formatBytes,
	formatDateTime,
	loadFiles,
	renameFile,
	rootFolder,
	selectedFolderNode,
	state,
	uploadFiles,
} from "./assets_store";
import { openNewFolder } from "./modals";

function stopRenamingFile(): void {
	state.renamingFileId = null;
	m.redraw();
}

/** Inline rename of a file row. Leaving the field saves — and so does
 * Escape, where the browser fires `blur` for the removed field. */
function renameFileInput(file: AssetFile): m.Vnode {
	return (
		<RenameInput
			class="ov-rename"
			target={state}
			prop="renameValue"
			onCommit={() => {
				void renameFile(file, state.renameValue);
				stopRenamingFile();
			}}
			onCancel={stopRenamingFile}
		/>
	);
}

/** A file row: name (or the rename field), size, date and row actions. */
function fileRow(file: AssetFile): m.Vnode {
	return (
		<tr
			key={file.id}
			class={state.dragFileId === file.id ? "dragging" : undefined}
			draggable
			{...fileRowDragHandlers(file)}
		>
			<td class="dash-name">
				{state.renamingFileId === file.id ? (
					renameFileInput(file)
				) : (
					<span class="asset-file-name">
						<span class="asset-file-icon">
							<Icon
								name={fileIcon(file.mimeType, file.name)}
								class="role-icon"
							/>
						</span>
						{file.name}
					</span>
				)}
			</td>
			<td class="muted">{formatBytes(file.size)}</td>
			<td class="muted">{formatDateTime(file.updatedAt)}</td>
			<RowActions>
				<IconLink
					href={`/api/assets/files/${file.id}`}
					label={t("assets.download")}
					icon={<Icon name="download" class="role-icon" />}
				/>
				<IconButton
					label={t("assets.rename")}
					icon={<Icon name="edit" class="role-icon" />}
					onclick={() => {
						state.renamingFileId = file.id;
						state.renameValue = file.name;
						m.redraw();
					}}
				/>
			</RowActions>
		</tr>
	);
}

export function filesPanel(): m.Vnode {
	// No selection means "inside the root": its files are the default view,
	// and "New folder" / uploads target it.
	const folder = selectedFolderNode() ?? rootFolder();
	if (!folder)
		return (
			<Card class="asset-files-card">
				<EmptyState message={t("assets.select_folder")} />
			</Card>
		);
	const filesState = state.files.get(folder.id);
	return (
		<Card class="asset-files-card" title={t("assets.title")}>
			<input
				type="file"
				multiple
				hidden
				data-asset-upload
				onchange={(ev: Event) => {
					const input = ev.target as HTMLInputElement;
					const files = input.files ? Array.from(input.files) : [];
					input.value = "";
					if (files.length) void uploadFiles(folder.id, files);
				}}
			/>
			<Toolbar label={t("assets.files_in", { name: folder.name })}>
				<Button
					label={
						state.uploading > 0 ? t("assets.uploading") : t("assets.upload")
					}
					disabled={state.uploading > 0}
					onclick={() =>
						document
							.querySelector<HTMLInputElement>("[data-asset-upload]")
							?.click()
					}
				/>
				<Button
					label={t("assets.new_folder")}
					onclick={() => openNewFolder(folder.id)}
				/>
			</Toolbar>
			<div
				class={state.filesOverPanel ? "asset-dropzone over" : "asset-dropzone"}
				{...filesDropHandlers(folder.id)}
			>
				{filesState?.status === "loading" ? (
					<p class="muted">{t("overlay.loading")}</p>
				) : filesState?.status === "error" ? (
					<EmptyState message={filesState.error}>
						<Toolbar>
							<Button
								label={t("assets.retry")}
								onclick={() => loadFiles(folder.id, { useCache: false })}
							/>
						</Toolbar>
					</EmptyState>
				) : !filesState?.files.length ? (
					<EmptyState message={t("assets.empty_drop")} />
				) : (
					<Table
						columns={[
							{ key: "name", header: t("overlay.name") },
							{ key: "size", header: t("assets.size") },
							{
								key: "modified",
								header: t("assets.modified"),
							},
						]}
					>
						{filesState.files.map(fileRow)}
					</Table>
				)}
			</div>
		</Card>
	);
}
