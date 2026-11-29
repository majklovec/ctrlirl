import type { FolderNode } from "./assets_store";

type Children = ReadonlyMap<
	string,
	readonly FolderNode[] | "loading" | "error"
>;

function loaded(children: Children, id: string): readonly FolderNode[] {
	const entry = children.get(id);
	return typeof entry === "object" ? entry : [];
}

export function folderTreeIndex(children: Children, draggedId?: string) {
	const byId = new Map<string, FolderNode>();
	for (const nodes of children.values()) {
		if (typeof nodes === "object") {
			for (const node of nodes) byId.set(node.id, node);
		}
	}

	const dragged = draggedId ? byId.get(draggedId) : undefined;
	const blocked = new Set(draggedId ? [draggedId] : []);
	if (dragged) {
		const pending = [dragged.id];
		while (pending.length) {
			const id = pending.pop();
			if (id === undefined) break;
			for (const child of loaded(children, id)) {
				if (blocked.has(child.id)) continue;
				blocked.add(child.id);
				pending.push(child.id);
			}
		}
		if (dragged.parentId !== null) blocked.add(dragged.parentId);
	}

	return {
		/** The invisible root does not count towards the ARIA level. */
		level(id: string): number {
			let depth = 0;
			let cursor = byId.get(id);
			while (cursor && cursor.parentId !== null && depth < 64) {
				depth++;
				cursor = byId.get(cursor.parentId);
			}
			return Math.max(1, depth);
		},
		dropBlocked: (id: string): boolean => blocked.has(id),
	};
}

export type FolderTreeIndex = ReturnType<typeof folderTreeIndex>;
