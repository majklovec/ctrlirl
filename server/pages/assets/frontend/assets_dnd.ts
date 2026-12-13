/*
 * Drag-and-drop wiring of the assets manager. In-app moves carry the dragged
 * item's id under one of the custom mime types below (browser files use the
 * native "Files" type). Each export returns the drag-event handlers a view
 * spreads onto its source or drop-target element, so the views stay
 * declarative; this module owns the payloads, the drop highlights and the
 * moves themselves.
 */
import type { ToastSlot } from "@ui/components/";
import { confirmDialog } from "@ui/components/confirm";
import { t } from "@ui/i18n";
import m from "mithril";
import type { AssetFile, FolderNode } from "./assets_store";
import {
	deleteFile,
	deleteFolder,
	moveFile,
	moveFolder,
	state,
	uploadFiles,
} from "./assets_store";
import type { FolderTreeIndex } from "./assets_tree";

/** DnD mime types for the in-app moves (browser files use the "Files" type). */
export const DND_FOLDER = "application/x-asset-folder";
export const DND_FILE = "application/x-asset-file";

/** The "can't drop on own subtree" toast may show at most once per drag. */
let blockedDropToastShown = false;

/** A loaded folder node by id (the lazy tree keeps loaded levels here). */
function findFolder(id: string): FolderNode | undefined {
	for (const kids of state.children.values())
		if (Array.isArray(kids)) {
			const found = kids.find((k) => k.id === id);
			if (found) return found;
		}
	return undefined;
}

/** Move a file known by id only (drag-and-drop payloads carry just the id):
 * look the row up in the loaded caches, then via the meta endpoint. */
async function moveFileToFolder(
	fileId: string,
	folderId: string,
): Promise<void> {
	for (const files of state.fileCache.values()) {
		const file = files.find((f) => f.id === fileId);
		if (file) {
			await moveFile(file, folderId);
			return;
		}
	}
	try {
		const res = await fetch(`/api/assets/file-meta/${fileId}`, {
			cache: "no-store",
		});
		if (res.ok) {
			const body = (await res.json()) as { file?: AssetFile };
			if (body.file) await moveFile(body.file, folderId);
		}
	} catch (err) {
		console.error("assets move:", err);
	}
}

/** Drop a dragged folder/file on the trash: confirm, then delete. */
async function trashDrop(ev: DragEvent): Promise<void> {
	state.trashOver = false;
	const dt = ev.dataTransfer;
	const folderId = dt?.getData(DND_FOLDER);
	const fileId = dt?.getData(DND_FILE);
	if (folderId) {
		const folder = findFolder(folderId);
		if (
			folder &&
			(await confirmDialog(
				t("assets.confirm_delete_folder", { name: folder.name }),
				{ danger: true },
			))
		)
			await deleteFolder(folder);
	} else if (fileId) {
		let file: AssetFile | undefined;
		for (const files of state.fileCache.values()) {
			file = files.find((f) => f.id === fileId);
			if (file) break;
		}
		if (
			file &&
			(await confirmDialog(
				t("assets.confirm_delete_file", { name: file.name }),
				{
					danger: true,
				},
			))
		)
			await deleteFile(file);
	}
}

/** The drag handlers of a tree folder node: source and drop target.
 * `index` answers whether the drop would create a cycle; `toast` carries the
 * page's notice slot for the refusal. */
export function treeNodeDragHandlers(
	folder: FolderNode,
	index: FolderTreeIndex,
	toast: ToastSlot,
) {
	// The dragged folder moves into the target folder. Moving up (onto an
	// ancestor, a sibling, …) is fine; it is blocked only onto itself, its
	// direct parent (a no-op) and onto a folder inside its own subtree
	// (that would create a cycle).
	const dropBlocked = index.dropBlocked(folder.id);
	return {
		ondragstart: (ev: DragEvent) => {
			const dt = ev.dataTransfer;
			dt?.setData(DND_FOLDER, folder.id);
			if (dt) dt.effectAllowed = "move";
			state.dragging = { kind: "folder", id: folder.id };
			blockedDropToastShown = false;
			m.redraw();
		},
		ondragend: () => {
			state.dragging = null;
			state.dropTarget = null;
			m.redraw();
		},
		ondragover: (ev: DragEvent) => {
			const types = Array.from(ev.dataTransfer?.types ?? []);
			const isFileDrag =
				types.includes("Files") ||
				types.includes("file") ||
				!!ev.dataTransfer?.files.length;
			const isAssetDrag =
				types.includes(DND_FOLDER) || types.includes(DND_FILE);
			if (isAssetDrag && dropBlocked) {
				// The drop is refused (cycle); keep the browser's no-drop
				// cursor and explain the reason once per drag.
				if (!blockedDropToastShown) {
					blockedDropToastShown = true;
					toast.show(t("assets.move_would_cycle"));
				}
				return;
			}
			if (isAssetDrag || isFileDrag) {
				ev.preventDefault();
				if (state.dropTarget !== folder.id) {
					state.dropTarget = folder.id;
					m.redraw();
				}
			}
		},
		ondragleave: () => {
			if (state.dropTarget === folder.id) {
				state.dropTarget = null;
				m.redraw();
			}
		},
		ondrop: async (ev: DragEvent) => {
			ev.preventDefault();
			const dt = ev.dataTransfer;
			const draggedFolder = dt?.getData(DND_FOLDER);
			const draggedFile = dt?.getData(DND_FILE);
			state.dropTarget = null;
			state.dragging = null;
			m.redraw();
			// The dragged folder moves into the (target) folder it is
			// dropped on — standard file-manager semantics.
			if (draggedFolder) {
				const dNode = findFolder(draggedFolder);
				if (dNode) await moveFolder(dNode, folder.id);
			} else if (draggedFile) await moveFileToFolder(draggedFile, folder.id);
			else if (dt?.files.length)
				await uploadFiles(folder.id, Array.from(dt.files));
		},
	};
}

/** The drag handlers of a file row (source of an in-app move). */
export function fileRowDragHandlers(file: AssetFile) {
	return {
		ondragstart: (ev: DragEvent) => {
			const dt = ev.dataTransfer;
			dt?.setData(DND_FILE, file.id);
			if (dt) dt.effectAllowed = "move";
			state.dragging = {
				kind: "file",
				id: file.id,
			};
			state.dragFileId = file.id;
			m.redraw();
		},
		ondragend: () => {
			state.dragging = null;
			state.dragFileId = null;
			state.dropTarget = null;
			m.redraw();
		},
	};
}

/** The drop handlers of a folder's file panel: browser files upload here. */
export function filesDropHandlers(folderId: string) {
	return {
		ondragover: (ev: DragEvent) => {
			const dt = ev.dataTransfer;
			const isFileDrag =
				Array.from(dt?.types ?? []).includes("Files") ||
				Array.from(dt?.types ?? []).includes("file") ||
				!!dt?.files.length;
			if (isFileDrag) {
				ev.preventDefault();
				state.filesOverPanel = true;
				m.redraw();
			}
		},
		ondragleave: () => {
			state.filesOverPanel = false;
			m.redraw();
		},
		ondrop: async (ev: DragEvent) => {
			ev.preventDefault();
			state.filesOverPanel = false;
			m.redraw();
			const files = ev.dataTransfer?.files;
			if (files?.length) await uploadFiles(folderId, Array.from(files));
		},
	};
}

/** The drag handlers of the floating trash drop zone. */
export function trashDropHandlers() {
	return {
		ondragover: (ev: DragEvent) => {
			const types = Array.from(ev.dataTransfer?.types ?? []);
			if (types.includes(DND_FOLDER) || types.includes(DND_FILE)) {
				ev.preventDefault();
				if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
				if (!state.trashOver) {
					state.trashOver = true;
					m.redraw();
				}
			}
		},
		ondragleave: () => {
			if (state.trashOver) {
				state.trashOver = false;
				m.redraw();
			}
		},
		ondrop: (ev: DragEvent) => {
			ev.preventDefault();
			void trashDrop(ev);
		},
	};
}
