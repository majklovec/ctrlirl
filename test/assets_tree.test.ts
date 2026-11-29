import { expect, test } from "bun:test";
import type { FolderNode } from "../server/pages/assets/frontend/assets_store";
import { folderTreeIndex } from "../server/pages/assets/frontend/assets_tree";

function folder(id: string, parentId: string | null): FolderNode {
	return {
		id,
		parentId,
		name: id,
		createdAt: 0,
		hasChildren: true,
		fileCount: 0,
	};
}

test("folder index counts visible depth and blocks invalid moves", () => {
	const children = new Map([
		["", [folder("root", null)]],
		["root", [folder("parent", "root"), folder("sibling", "root")]],
		["parent", [folder("child", "parent")]],
		["child", [folder("grandchild", "child")]],
		["grandchild", [folder("leaf", "grandchild")]],
	]);
	const tree = folderTreeIndex(children, "child");
	expect(tree.level("parent")).toBe(1);
	expect(tree.level("child")).toBe(2);
	expect(tree.level("leaf")).toBe(4);
	for (const id of ["parent", "child", "grandchild", "leaf"])
		expect(tree.dropBlocked(id), id).toBe(true);
	for (const id of ["root", "sibling"])
		expect(tree.dropBlocked(id), id).toBe(false);
	expect(folderTreeIndex(children).dropBlocked("parent")).toBe(false);
});

test("folder index visits descendants beyond the old traversal limit", () => {
	const branches = Array.from({ length: 600 }, (_, i) =>
		folder(`branch-${i}`, "root"),
	);
	const children = new Map([
		["", [folder("root", null)]],
		["root", branches],
		["branch-599", [folder("leaf", "branch-599")]],
		["leaf", [folder("root", null)]],
	]);
	const tree = folderTreeIndex(children, "root");
	expect(tree.level("leaf")).toBe(2);
	expect(tree.dropBlocked("leaf")).toBe(true);
	expect(tree.dropBlocked("elsewhere")).toBe(false);
});
