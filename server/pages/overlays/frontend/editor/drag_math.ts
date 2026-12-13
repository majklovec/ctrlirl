import type { Transform } from "../../overlay";

/* The overlay editor's drag math, extracted from canvas.tsx as pure
 * functions so it can be unit-tested without a DOM or the store: snapping a
 * box's edges/center to targets, the per-handle resize geometry, and the
 * rotated box of a line-endpoint drag. The store-side callers live in
 * canvas.tsx. */

/** The smallest box the resize handles may produce. */
export const MIN_BOX_SIZE = 4;

/**
 * The closest edge-or-center of `edges` to any target in `targets`, within
 * `threshold`. Returns the signed shift (target - edge) and the target, or
 * null when nothing is within the threshold. Ties keep the first target
 * found, exactly like the original scan.
 */
export function bestSnap(
	edges: number[],
	targets: number[],
	threshold: number,
): { delta: number; target: number } | null {
	let best = Infinity;
	let target: number | null = null;
	for (const e of edges) {
		for (const t of targets) {
			const d = t - e;
			if (Math.abs(d) < threshold && Math.abs(d) < Math.abs(best)) {
				best = d;
				target = t;
			}
		}
	}
	return target === null ? null : { delta: best, target };
}

/**
 * Snap a position to the targets on both axes (edges and centers are passed
 * in by the caller): each axis shifts as a whole when its best match is
 * within `threshold`, and rounds when it snapped. Returns the (possibly
 * snapped + rounded) position and the guide lines the canvas draws.
 */
export function snapPosition(
	x: number,
	y: number,
	xEdges: number[],
	yEdges: number[],
	xTargets: number[],
	yTargets: number[],
	threshold: number,
): { x: number; y: number; gx: number | null; gy: number | null } {
	const bx = bestSnap(xEdges, xTargets, threshold);
	const by = bestSnap(yEdges, yTargets, threshold);
	return {
		x: bx === null ? x : Math.round(x + bx.delta),
		y: by === null ? y : Math.round(y + by.delta),
		gx: bx === null ? null : bx.target,
		gy: by === null ? null : by.target,
	};
}

/**
 * The geometry a box-resize produces from the start transform and the pixel
 * delta: the dragged handle's sides follow the pointer (w/n handles move the
 * opposite edge), `keepAspect` (Shift + a corner handle) lets the dominant
 * axis decide the size and follows the start ratio, and both axes floor at
 * MIN_BOX_SIZE. The edge opposite the dragged handle stays fixed.
 */
export function resizeBox(
	start: Transform,
	handle: string,
	dx: number,
	dy: number,
	keepAspect: boolean,
): { x: number; y: number; width: number; height: number } {
	let width = start.width;
	let height = start.height;
	if (handle.includes("e")) width = start.width + dx;
	if (handle.includes("s")) height = start.height + dy;
	if (handle.includes("w")) width = start.width - dx;
	if (handle.includes("n")) height = start.height - dy;
	// Shift + corner handle = keep the aspect ratio: the dominant delta
	// decides the size, the other axis follows the start ratio.
	if (
		keepAspect &&
		handle.length === 2 &&
		start.width > 0 &&
		start.height > 0
	) {
		const ratio = start.width / start.height;
		if (Math.abs(width - start.width) >= Math.abs(height - start.height))
			height = width / ratio;
		else width = height * ratio;
	}
	if (width < MIN_BOX_SIZE) width = MIN_BOX_SIZE;
	if (height < MIN_BOX_SIZE) height = MIN_BOX_SIZE;
	// The edge opposite the dragged handle stays fixed, so w/n handles anchor
	// the right/bottom edge and e/s handles the left/top edge.
	return {
		x: handle.includes("w") ? start.x + start.width - width : start.x,
		y: handle.includes("n") ? start.y + start.height - height : start.y,
		width,
		height,
	};
}

/**
 * Re-clamp a (possibly snapped) resize result: snapping can shrink the box
 * below MIN_BOX_SIZE when two edges land on one target — restore the size
 * keeping the same anchored edge, i.e. a w handle keeps the right edge and
 * an n handle the bottom edge where they were before the clamp.
 */
export function reclampSnapped(
	snapped: { x: number; y: number; width: number; height: number },
	handle: string,
): { x: number; y: number; width: number; height: number } {
	let { x, y, width, height } = snapped;
	if (width < MIN_BOX_SIZE) {
		if (handle.includes("w")) x = x + snapped.width - MIN_BOX_SIZE;
		width = MIN_BOX_SIZE;
	}
	if (height < MIN_BOX_SIZE) {
		if (handle.includes("n")) y = y + snapped.height - MIN_BOX_SIZE;
		height = MIN_BOX_SIZE;
	}
	return { x, y, width, height };
}

/**
 * The rotated box a line-endpoint drag produces. All math happens in the
 * box's unrotated frame (the rotation is constant during the drag): the
 * fixed endpoint (the one that is NOT being dragged) stays put, and the box
 * spans the fixed endpoint and the pointer, normalized to min/abs form so
 * the line runs along one of the box diagonals. Returns the pointer offset
 * in the box frame (which the element's onEndpointDrag hook reads to decide
 * the diagonal), the box size and the new world center.
 */
export function lineDragBox(
	start: Transform,
	draggingEndB: boolean,
	pointerX: number,
	pointerY: number,
): {
	ux: number;
	uy: number;
	width: number;
	height: number;
	cx: number;
	cy: number;
} {
	const th = (start.rotation * Math.PI) / 180;
	const cos = Math.cos(th);
	const sin = Math.sin(th);
	const c0x = start.x + start.width / 2;
	const c0y = start.y + start.height / 2;
	// fixed endpoint (the one NOT being dragged), local and world
	const fx = draggingEndB ? start.x : start.x + start.width;
	const fy = draggingEndB ? start.y : start.y + start.height;
	const fwx = c0x + (fx - c0x) * cos - (fy - c0y) * sin;
	const fwy = c0y + (fx - c0x) * sin + (fy - c0y) * cos;
	// pointer, in the box frame measured from the fixed endpoint
	const vx = pointerX - fwx;
	const vy = pointerY - fwy;
	const ux = vx * cos + vy * sin;
	const uy = -vx * sin + vy * cos;
	// new world center: fixed endpoint + rotated half-diagonal
	return {
		ux,
		uy,
		width: Math.abs(ux),
		height: Math.abs(uy),
		cx: fwx + (ux * cos - uy * sin) / 2,
		cy: fwy + (ux * sin + uy * cos) / 2,
	};
}
