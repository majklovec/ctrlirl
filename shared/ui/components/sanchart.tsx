/** @jsx m */
/**
 * Sankey diagram (inline SVG, no dependencies) laid out per stream-day:
 * the `markers` form one column each, spread across the top of the chart,
 * and the chatters stack as lanes on the left. Bezier spline ribbons
 * connect each user's lane node to their node block inside the stream-day
 * columns they chattered on — thickness proportional to the message
 * count, so the diagram reads as "who chattered on which stream".
 */
// biome-ignore lint/correctness/noUnusedImports: used as the JSX factory
import m from "mithril";
import type { MithrilJSXComponent } from "../jsx";

export interface SankeyNodeInput {
	id: string;
	name: string;
}

export interface SankeyLinkInput {
	source: string;
	target: string;
	value: number;
}

const W = 640;
const H = 400;
const NODE_W = 10;
const MARGIN = { top: 8, right: 8, bottom: 8, left: 8 } as const;
/** Header labels row + marker band at the top of the chart. */
const HEADER_ROOM = 16;
const MARKER_BAND = 10;
/** Label room on the left (chatter names). */
const LABEL_ROOM = 110;
/** Gap between two marker columns. */
const COLUMN_GAP = 10;

const truncate = (name: string, max = 18): string =>
	name.length > max ? `${name.slice(0, max - 1)}…` : name;

/** Bezier ribbon between two vertically offset horizontal edges, with
 * matching thickness at both ends (spline flows left-to-right). */
function ribbonSpline(
	sx: number,
	sy: number,
	tx: number,
	ty: number,
	t: number,
): string {
	const mid = sx + (tx - sx) / 2;
	return [
		`M ${sx} ${sy}`,
		`C ${mid} ${sy}, ${mid} ${ty}, ${tx} ${ty}`,
		`L ${tx} ${ty + t}`,
		`C ${mid} ${ty + t}, ${mid} ${sy + t}, ${sx} ${sy + t}`,
		"Z",
	].join(" ");
}

interface Lane {
	id: string;
	name: string;
	/** Total message count across the lane's ribbons. */
	value: number;
	/** Top edge of the lane band. */
	y: number;
	/** Lane band height = value on the shared scale. */
	height: number;
	/** Active stream-day ids, in column order. */
	links: SankeyLinkInput[];
}

interface Column {
	id: string;
	name: string;
	x: number;
	width: number;
}

/** Multi-marker Sankey: one column per marker (stream-day) across the
 * top, chatters as horizontal lanes on the left, horizontal ribbons from
 * each lane into its stream-day columns. */
export const SanChart = {
	view: (vnode) => {
		const { nodes, links, markers, title } = vnode.attrs;
		const empty = (
			<svg class="sk" role="img" aria-hidden="true" viewBox={`0 0 ${W} ${H}`} />
		);
		const incoming = new Map<string, number>();
		for (const link of links)
			incoming.set(link.target, (incoming.get(link.target) ?? 0) + link.value);
		const markerIds = (markers ?? []).filter(
			(id) => (incoming.get(id) ?? 0) > 0,
		);
		if (!links.length || !nodes.length || !markerIds.length) return empty;
		const total = links.reduce((sum, link) => sum + link.value, 0);
		if (total <= 0) return empty;

		const byId = new Map(nodes.map((node) => [node.id, node.name]));

		// Marker columns: equal width, centered in the area right of the
		// lane labels, marker order preserved (newest first on the stats
		// page, left to right).
		const nodeX = MARGIN.left + LABEL_ROOM;
		const columnsLeft = nodeX + NODE_W + 12;
		const columnsRight = W - MARGIN.right;
		const columnWidth = Math.min(
			64,
			(columnsRight - columnsLeft - COLUMN_GAP * (markerIds.length - 1)) /
				Math.max(1, markerIds.length),
		);
		const blockWidth =
			columnWidth * markerIds.length +
			COLUMN_GAP * Math.max(0, markerIds.length - 1);
		let cursor =
			columnsLeft + Math.max(0, (columnsRight - columnsLeft - blockWidth) / 2);
		const columns: Column[] = markerIds.map((id) => {
			const column = {
				id,
				name: byId.get(id) ?? id,
				x: cursor,
				width: columnWidth,
			};
			cursor += columnWidth + COLUMN_GAP;
			return column;
		});
		const columnsOf = new Map(columns.map((column) => [column.id, column]));

		// Lanes: one per chatter, busiest on top; the lane band height is
		// the chatter's total message count on the shared vertical scale.
		const lanes: Lane[] = [...new Set(links.map((link) => link.source))]
			.map((id) => ({
				id,
				name: byId.get(id) ?? id,
				value: links
					.filter((link) => link.source === id)
					.reduce((sum, link) => sum + link.value, 0),
				y: 0,
				height: 0,
				links: links
					.filter((link) => link.source === id)
					.sort(
						(a, b) =>
							(columnsOf.get(a.target)?.x ?? 0) -
							(columnsOf.get(b.target)?.x ?? 0),
					),
			}))
			.sort((a, b) => b.value - a.value);

		const lanesTop = MARGIN.top + HEADER_ROOM + MARKER_BAND + 6;
		const lanesBottom = H - MARGIN.bottom;
		const laneGap = lanes.length > 1 ? Math.min(4, 40 / lanes.length) : 0;
		const scale =
			(lanesBottom - lanesTop - laneGap * Math.max(0, lanes.length - 1)) /
			total;
		let laneCursor = lanesTop;
		for (const lane of lanes) {
			lane.height = Math.max(1, lane.value * scale);
			lane.y = laneCursor;
			laneCursor += lane.height + laneGap;
		}

		// Column-side node blocks: each stream-day's chatters stack inside
		// its column (lane order, top to bottom), centered in the band;
		// every ribbon runs from a user's lane node to the user's block in
		// the stream column as a bezier spline of matching thickness.
		const band = lanesBottom - lanesTop;
		const stackTop = new Map<string, number>();
		const stackUsed = new Map<string, number>();
		for (const column of columns) {
			const columnTotal = incoming.get(column.id) ?? 0;
			const stackHeight = Math.min(band, columnTotal * scale);
			stackTop.set(column.id, lanesTop + Math.max(0, (band - stackHeight) / 2));
			stackUsed.set(column.id, 0);
		}
		const ribbons: m.Children[] = [];
		const blocks: m.Children[] = [];
		for (const lane of lanes) {
			let laneUsed = 0;
			for (const link of lane.links) {
				const column = columnsOf.get(link.target);
				if (!column) continue;
				const t = Math.max(1, link.value * scale);
				const top = stackTop.get(column.id) ?? lanesTop;
				const used = stackUsed.get(column.id) ?? 0;
				stackUsed.set(column.id, used + t);
				const sx = nodeX + NODE_W;
				const sy = lane.y + laneUsed;
				const tx = column.x;
				const ty = top + used;
				laneUsed += t;
				ribbons.push(
					<path
						key={`sk-ribbon-${lane.id}-${link.target}`}
						class="sk-ribbon"
						d={ribbonSpline(sx, sy, tx, ty, t)}
						aria-label={`${lane.name} → ${column.name}: ${link.value}`}
					/>,
				);
				blocks.push(
					<rect
						key={`sk-block-${lane.id}-${link.target}`}
						class="sk-node"
						x={tx}
						y={ty}
						width={Math.min(NODE_W, column.width)}
						height={t}
						rx={2}
					/>,
				);
			}
		}

		return (
			<svg
				class="sk"
				viewBox={`0 0 ${W} ${H}`}
				role="img"
				aria-label={title}
				preserveAspectRatio="xMidYMid meet"
			>
				<g class="sk-links">{ribbons}</g>
				<g class="sk-nodes">
					{blocks}
					{columns.map((column) => (
						<rect
							key={`sk-marker-${column.id}`}
							class="sk-node sk-marker"
							x={column.x}
							y={MARGIN.top + HEADER_ROOM}
							width={column.width}
							height={MARKER_BAND}
							rx={2}
						/>
					))}
					{lanes.map((lane) => (
						<rect
							key={`sk-node-${lane.id}`}
							class="sk-node"
							x={nodeX}
							y={lane.y}
							width={NODE_W}
							height={lane.height}
							rx={2}
						/>
					))}
				</g>
				<g class="sk-labels">
					{columns.map((column) => (
						<text
							key={`sk-header-${column.id}`}
							class="sk-header"
							x={column.x + column.width / 2}
							y={MARGIN.top + 11}
							text-anchor="middle"
						>
							<title>{column.name}</title>
							{truncate(column.name, 10)}
						</text>
					))}
					{lanes.map((lane) => (
						<text
							key={`sk-name-${lane.id}`}
							class="sk-lane-name"
							x={nodeX - 6}
							y={lane.y + lane.height / 2 + 3}
							text-anchor="end"
						>
							{truncate(lane.name, 16)}
						</text>
					))}
				</g>
			</svg>
		);
	},
} as MithrilJSXComponent<{
	nodes: SankeyNodeInput[];
	links: SankeyLinkInput[];
	markers: readonly string[];
	title?: string;
}>;
