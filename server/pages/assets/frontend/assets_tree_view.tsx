/** @jsx m */
/*
 * The assets manager's folder tree: a lazily expanding tree with roving
 * tabindex keyboard navigation (arrows + Enter). The drag-and-drop wiring of
 * the nodes lives in assets_dnd.ts; the dialogs opened from a row live in
 * modals.tsx.
 */

import type { ToastSlot } from "@ui/components/";
import { IconButton } from "@ui/components/";
import { Icon } from "@ui/components/icons";
import { t } from "@ui/i18n";
import m from "mithril";
import { treeNodeDragHandlers } from "./assets_dnd";
import {
	collapse,
	expand,
	type FolderNode,
	rootFolder,
	selectFolder,
	state,
	toggleExpand,
	visibleTree,
} from "./assets_store";
import { type FolderTreeIndex, folderTreeIndex } from "./assets_tree";
import { openRenameFolder } from "./modals";

export function focusNode(id: string): void {
	const el = document.querySelector<HTMLElement>(`[data-asset-node="${id}"]`);
	el?.focus({ preventScroll: true });
	el?.scrollIntoView({ block: "nearest" });
}

function treeNode(
	folder: FolderNode,
	index: FolderTreeIndex,
	toast: ToastSlot,
): m.Vnode {
	const isExpanded = state.expanded.has(folder.id);
	const isSelected = state.selectedId === folder.id;
	const isFocus = state.focusId === folder.id;
	const isDropTarget = state.dropTarget === folder.id;
	const drag = state.dragging;
	const dropBlocked = index.dropBlocked(folder.id);
	const level = index.level(folder.id);

	const keyNav = (ev: KeyboardEvent): void => {
		const nodes = visibleTree();
		const index = nodes.findIndex((n) => n.id === folder.id);
		switch (ev.key) {
			case "ArrowDown": {
				const next = nodes[index + 1];
				if (next) {
					state.focusId = next.id;
					m.redraw();
					focusNode(next.id);
				}
				ev.preventDefault();
				break;
			}
			case "ArrowUp": {
				const prev = index > 0 ? nodes[index - 1] : undefined;
				if (prev) {
					state.focusId = prev.id;
					m.redraw();
					focusNode(prev.id);
				}
				ev.preventDefault();
				break;
			}
			case "ArrowRight":
				ev.preventDefault();
				if (!folder.hasChildren) break;
				if (!isExpanded) void expand(folder);
				else {
					const first = state.children.get(folder.id);
					if (Array.isArray(first) && first.length) {
						state.focusId = first[0].id;
						m.redraw();
						focusNode(first[0].id);
					}
				}
				break;
			case "ArrowLeft":
				ev.preventDefault();
				if (isExpanded) collapse(folder);
				// The root is not a visible node: top-level folders are the
				// leftmost edge of the tree.
				else if (folder.parentId && folder.parentId !== rootFolder()?.id) {
					state.focusId = folder.parentId;
					m.redraw();
					focusNode(folder.parentId);
				}
				break;
			case "Enter":
			case " ":
				ev.preventDefault();
				selectFolder(folder);
				if (folder.hasChildren && !isExpanded) void expand(folder);
				break;
		}
	};

	const isDragSource =
		!!drag && drag.kind === "folder" && drag.id === folder.id;

	return (
		<div
			class={[
				"asset-tree-node",
				isSelected ? "selected" : "",
				isDropTarget && !dropBlocked ? "drop-target" : "",
				dropBlocked ? "drop-blocked" : "",
				isDragSource ? "dragging" : "",
			]
				.filter(Boolean)
				.join(" ")}
			data-asset-node={folder.id}
			role="treeitem"
			aria-level={String(level)}
			style={{
				paddingLeft: `${0.4 + (level - 1) * 0.9}rem`,
			}}
			aria-selected={isSelected}
			aria-expanded={folder.hasChildren ? isExpanded : undefined}
			title={dropBlocked ? t("assets.move_would_cycle") : undefined}
			tabindex={isFocus ? 0 : -1}
			onkeydown={keyNav}
			onfocus={() => {
				state.focusId = folder.id;
			}}
			draggable
			{...treeNodeDragHandlers(folder, index, toast)}
			onclick={() => {
				selectFolder(folder);
				if (folder.hasChildren && !isExpanded) void expand(folder);
			}}
		>
			<button
				type="button"
				class={
					folder.hasChildren
						? `asset-chevron${isExpanded ? " open" : ""}`
						: "asset-chevron spacer"
				}
				aria-label={
					folder.hasChildren
						? isExpanded
							? undefined
							: t("assets.expand")
						: undefined
				}
				aria-expanded={folder.hasChildren ? isExpanded : undefined}
				tabindex={-1}
				onclick={(ev: Event) => {
					ev.stopPropagation();
					if (folder.hasChildren) toggleExpand(folder);
				}}
			>
				{folder.hasChildren ? <Icon name="chevron" class="role-icon" /> : null}
			</button>
			<span class="asset-tree-icon">
				<Icon name="folder" class="role-icon" />
			</span>
			<span class="asset-tree-name" title={folder.name}>
				{folder.name}
			</span>
			{folder.fileCount > 0 ? (
				<span class="asset-tree-count muted" title={t("assets.file_count")}>
					{folder.fileCount}
				</span>
			) : null}
			<span class="asset-tree-actions">
				{folder.parentId !== null
					? [
							<IconButton
								key="rename"
								label={t("assets.rename")}
								icon={<Icon name="edit" class="role-icon" />}
								onclick={(ev: Event) => {
									ev.stopPropagation();
									openRenameFolder(folder);
								}}
							/>,
						]
					: null}
			</span>
		</div>
	);
}

function treeNodes(
	folder: FolderNode,
	index: FolderTreeIndex,
	toast: ToastSlot,
): m.Vnode[] {
	const out: m.Vnode[] = [treeNode(folder, index, toast)];
	if (state.expanded.has(folder.id))
		out.push(...treeChildren(folder, index, toast));
	return out;
}

/** A folder's expanded sub-tree: its children (or a loading placeholder). */
function treeChildren(
	folder: FolderNode,
	index: FolderTreeIndex,
	toast: ToastSlot,
): m.Vnode[] {
	const kids = state.children.get(folder.id);
	if (Array.isArray(kids))
		return kids.flatMap((kid) => treeNodes(kid, index, toast));
	// No `key` here: the surrounding tree nodes are unkeyed and Mithril
	// forbids mixing keyed and unkeyed vnodes in a fragment.
	return [
		<div
			class="asset-tree-kids"
			style={{
				paddingLeft: `${1.3 + (index.level(folder.id) - 1) * 0.9}rem`,
			}}
		>
			<span class="muted">{t("mgmt.loading")}</span>
		</div>,
	];
}

/** The tree shows the contents of the root — the root itself is not a node. */
export function folderTree(toast: ToastSlot): m.Vnode {
	const roots = state.children.get("");
	const root = Array.isArray(roots) ? (roots[0] ?? null) : null;
	const kids = root ? state.children.get(root.id) : undefined;
	const drag = state.dragging;
	const index = folderTreeIndex(
		state.children,
		drag?.kind === "folder" ? drag.id : undefined,
	);
	return (
		<div role="tree" aria-label={t("assets.title")} class="asset-tree">
			{root ? (
				Array.isArray(kids) ? (
					kids.length ? (
						kids.map((folder) => treeNodes(folder, index, toast))
					) : (
						<p class="muted">{t("assets.tree_empty")}</p>
					)
				) : kids === "loading" ? (
					<p class="muted">{t("mgmt.loading")}</p>
				) : (
					<p class="muted">{t("assets.error")}</p>
				)
			) : roots === "loading" ? (
				<p class="muted">{t("mgmt.loading")}</p>
			) : roots === "error" ? (
				<p class="muted">{t("assets.error")}</p>
			) : (
				<p class="muted">{t("assets.tree_empty")}</p>
			)}
		</div>
	);
}
