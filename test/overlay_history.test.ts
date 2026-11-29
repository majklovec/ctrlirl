import { expect, test } from "bun:test";
import {
	type HistEntry,
	recordSnapshot,
	stepHistory,
} from "../server/pages/overlays/frontend/overlay_history";
import type { OverlayElement } from "../server/pages/overlays/overlay";

function element(): OverlayElement {
	return {
		id: "element",
		type: "text",
		name: "Text",
		transform: { x: 0, y: 0, width: 10, height: 10, rotation: 0, opacity: 1 },
		props: { text: "before" },
		visible: true,
		locked: false,
		parentId: null,
		bindings: {},
	};
}

test("undo and redo exchange independent copies of scene elements", () => {
	const history = { past: [] as HistEntry[], future: [] as HistEntry[] };
	const elements = [element()];
	recordSnapshot(history, "overlay", elements);
	elements[0].props.text = "after";

	const undone = stepHistory(history.past, history.future, "overlay", elements);
	expect(undone).toBeDefined();
	expect(undone?.[0].props.text).toBe("before");

	const redone = stepHistory(
		history.future,
		history.past,
		"overlay",
		undone ?? [],
	);
	expect(redone?.[0].props.text).toBe("after");
	expect(history.future).toHaveLength(0);
});

test("new edits clear redo and keep no more than 100 undo entries", () => {
	const future = [{ overlayId: "overlay", elements: [element()] }];
	const history = { past: [] as HistEntry[], future };
	for (let i = 0; i <= 100; i++) recordSnapshot(history, String(i), []);
	expect(history.future).toHaveLength(0);
	expect(history.past).toHaveLength(100);
	expect(history.past[0].overlayId).toBe("1");
	expect(
		stepHistory(history.past, history.future, "other", []),
	).toBeUndefined();
});
