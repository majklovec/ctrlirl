import { expect, test } from "bun:test";
import {
	bestSnap,
	lineDragBox,
	MIN_BOX_SIZE,
	reclampSnapped,
	resizeBox,
	snapPosition,
} from "../server/pages/overlays/frontend/editor/drag_math";
import type { Transform } from "../server/pages/overlays/overlay";

function tf(over: Partial<Transform> = {}): Transform {
	return {
		x: 0,
		y: 0,
		width: 100,
		height: 50,
		rotation: 0,
		opacity: 1,
		...over,
	};
}

test("bestSnap picks the closest target within the threshold", () => {
	// edges 8-12 snap onto target 10; target 100 is out of range
	expect(bestSnap([8, 10, 12], [10, 100], 6)).toEqual({ delta: 0, target: 10 });
	expect(bestSnap([8, 12], [10], 6)).toEqual({ delta: 2, target: 10 });
	// exactly at the threshold does not snap
	expect(bestSnap([4], [10], 6)).toBeNull();
	expect(bestSnap([100], [10], 6)).toBeNull();
});

test("bestSnap ties keep the first target found", () => {
	// edge 10 is 5 away from both targets; the scan keeps the first
	expect(bestSnap([10], [5, 15], 6)).toEqual({ delta: -5, target: 5 });
});

test("snapPosition shifts and rounds each axis independently", () => {
	const r = snapPosition(
		10.4, // edge lands 0.4 from x-target 10
		200, // no y target close
		[10.4, 60.4],
		[200, 225],
		[10, 0],
		[0, 300],
		6,
	);
	expect(r.x).toBe(10); // snapped and rounded
	expect(r.y).toBe(200); // untouched
	expect(r.gx).toBe(10);
	expect(r.gy).toBeNull();
});

test("snapPosition without matches keeps raw positions", () => {
	const r = snapPosition(7.3, 9.6, [7.3], [9.6], [0, 100], [0, 100], 6);
	expect(r).toEqual({ x: 7.3, y: 9.6, gx: null, gy: null });
});

test("resizeBox follows the dragged handle and keeps the opposite edge", () => {
	// east handle: the left edge stays, the width follows the pointer
	expect(resizeBox(tf({ x: 10, y: 10 }), "e", 30, 999, false)).toEqual({
		x: 10,
		y: 10,
		width: 130,
		height: 50,
	});
	// west handle: the right edge stays anchored
	expect(resizeBox(tf({ x: 10, y: 10 }), "w", 30, 0, false)).toEqual({
		x: 110 - 70, // right edge (10 + 100) minus the new width (100 - 30)
		y: 10,
		width: 70,
		height: 50,
	});
	// south handle anchors the top edge
	expect(resizeBox(tf({ x: 5, y: 5 }), "s", 0, 25, false)).toEqual({
		x: 5,
		y: 5,
		width: 100,
		height: 75,
	});
});

test("resizeBox floors both axes at the minimum", () => {
	const r = resizeBox(tf({ x: 0, y: 0 }), "se", -500, -500, false);
	expect(r.width).toBe(MIN_BOX_SIZE);
	expect(r.height).toBe(MIN_BOX_SIZE);
	expect(r.x).toBe(0);
});

test("resizeBox with Shift keeps the start ratio on a corner", () => {
	const start = tf({ width: 100, height: 50 });
	// dominant axis is x (50 >= 20): the height follows the 2:1 ratio
	const wide = resizeBox(start, "se", 50, 20, true);
	expect(wide.width).toBe(150);
	expect(wide.height).toBe(75);
	// dominant axis is y: the width follows the ratio
	const tall = resizeBox(start, "se", 2, 30, true);
	expect(tall.height).toBe(80);
	expect(tall.width).toBe(160);
	// edge handles ignore the ratio
	expect(resizeBox(start, "e", 50, 20, true).height).toBe(50);
});

test("reclampSnapped restores the size keeping the anchored edge", () => {
	// a snapped w-handle box narrower than the minimum: the right edge
	// (snapped.x + snapped.width) stays where snapping left it
	const r = reclampSnapped({ x: 30, y: 0, width: 1, height: 40 }, "w");
	expect(r.width).toBe(MIN_BOX_SIZE);
	expect(r.x).toBe(30 + 1 - MIN_BOX_SIZE);
	expect(r.y).toBe(0);
	// n handle: the bottom edge stays
	const t = reclampSnapped({ x: 0, y: 3, width: 40, height: 2 }, "n");
	expect(t.height).toBe(MIN_BOX_SIZE);
	expect(t.y).toBe(3 + 2 - MIN_BOX_SIZE);
	// e/s handles clamp the size without moving the position
	const es = reclampSnapped({ x: 10, y: 20, width: 0, height: 0 }, "se");
	expect(es).toEqual({
		x: 10,
		y: 20,
		width: MIN_BOX_SIZE,
		height: MIN_BOX_SIZE,
	});
	// a healthy box passes through untouched
	expect(reclampSnapped({ x: 1, y: 2, width: 30, height: 40 }, "w")).toEqual({
		x: 1,
		y: 2,
		width: 30,
		height: 40,
	});
});

test("lineDragBox spans the fixed endpoint and the pointer", () => {
	// handle "a": the bottom-right corner is fixed; the pointer at the
	// top-left of the box yields exactly the start box
	const start = tf({ x: 100, y: 100, width: 240, height: 160 });
	const back = lineDragBox(start, false, 100, 100);
	expect(back).toEqual({
		ux: -240,
		uy: -160,
		width: 240,
		height: 160,
		cx: 220,
		cy: 180,
	});
	// handle "b": the top-left corner is fixed; the pointer at the dragged
	// end (the bottom-right corner) reproduces the start box again
	const fwd = lineDragBox(start, true, 340, 260);
	expect(fwd.width).toBe(240);
	expect(fwd.height).toBe(160);
	expect(fwd.cx).toBe(220);
	expect(fwd.cy).toBe(180);
});

test("lineDragBox works in the rotated frame", () => {
	// 90°-rotated box: the fixed endpoint (local top-left, world (25, 75))
	// stays put and the dragged endpoint is at world (75, -25), so a pointer
	// there reproduces the box — sizes in the box frame, not in world axes
	const start = tf({ x: 0, y: 0, width: 100, height: 50, rotation: 90 });
	const r = lineDragBox(start, false, 75, -25);
	expect(r.width).toBeCloseTo(100);
	expect(r.height).toBeCloseTo(50);
	// the endpoint drag hook reads the box-frame offset (ux/uy)
	expect(r.ux).toBeCloseTo(-100);
	expect(r.uy).toBeCloseTo(-50);
});
