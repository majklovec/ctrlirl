/** @jsx m */
/**
 * Sankey diagram (inline SVG, no dependencies) — the two-column
 * user → channel flow of the statistics page: one ribbon per user, whose
 * thickness is proportional to the message count of the link. Sources are
 * the `user:*` nodes, targets the channel nodes; everything else about the
 * layout (order, scale, offsets) is derived from the links.
 */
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
const NODE_PAD = 6;
const MARGIN = { top: 8, right: 8, bottom: 8, left: 8 } as const;
const LABEL_ROOM = 130;

interface PlacedNode {
	id: string;
	name: string;
	value: number;
	y: number;
	height: number;
	/** Consumed ribbon thickness so far (source side / target side). */
	outUsed: number;
	inUsed: number;
}

const truncate = (name: string, max = 18): string =>
	name.length > max ? `${name.slice(0, max - 1)}…` : name;

/** Two-column Sankey: sources (users) left, targets (channels) right. */
export const SanChart = {
	view: (vnode) => {
		const { nodes, links, title } = vnode.attrs;
		if (!links.length || !nodes.length)
			return (
				<svg
					class="sk"
					role="img"
					aria-hidden="true"
					viewBox={`0 0 ${W} ${H}`}
				/>
			);

		const byId = new Map(nodes.map((node) => [node.id, node]));
		const values = new Map<string, number>();
		for (const link of links) {
			values.set(link.source, (values.get(link.source) ?? 0) + link.value);
			values.set(link.target, (values.get(link.target) ?? 0) + link.value);
		}
		const total = links.reduce((sum, link) => sum + link.value, 0);
		if (total <= 0)
			return (
				<svg
					class="sk"
					role="img"
					aria-hidden="true"
					viewBox={`0 0 ${W} ${H}`}
				/>
			);

		const x0 = MARGIN.left + LABEL_ROOM;
		const x1 = W - MARGIN.right - LABEL_ROOM;
		const y0 = MARGIN.top;
		const y1 = H - MARGIN.bottom;

		const place = (ids: string[]): PlacedNode[] => {
			const ordered = [...ids].sort(
				(a, b) => (values.get(b) ?? 0) - (values.get(a) ?? 0),
			);
			const room = y1 - y0 - NODE_PAD * Math.max(0, ordered.length - 1);
			let cursor = y0;
			return ordered.map((id) => {
				const height = Math.max(1.5, ((values.get(id) ?? 0) / total) * room);
				const placed: PlacedNode = {
					id,
					name: byId.get(id)?.name ?? id,
					value: values.get(id) ?? 0,
					y: cursor,
					height: Math.min(height, y1 - cursor),
					outUsed: 0,
					inUsed: 0,
				};
				cursor += height + NODE_PAD;
				return placed;
			});
		};
		const sources = place([...new Set(links.map((link) => link.source))]);
		const targets = place([...new Set(links.map((link) => link.target))]);
		const sourceById = new Map(sources.map((node) => [node.id, node]));
		const targetById = new Map(targets.map((node) => [node.id, node]));

		const ribbons = [...links]
			.sort((a, b) => b.value - a.value)
			.map((link, index) => {
				const source = sourceById.get(link.source);
				const target = targetById.get(link.target);
				if (!source || !target) return null;
				// Ribbon thickness follows the node scale, so the ribbons of a
				// node exactly fill its height.
				const thickness = Math.max(
					1,
					Math.min(
						source.height / Math.max(1, source.value),
						target.height / Math.max(1, target.value),
					) * link.value,
				);
				const sy = source.y + source.outUsed;
				const ty = target.y + target.inUsed;
				source.outUsed += thickness;
				target.inUsed += thickness;
				const sx = x0 + NODE_W;
				const tx = x1;
				const mid = (sx + tx) / 2;
				const d = [
					`M ${sx} ${sy}`,
					`C ${mid} ${sy}, ${mid} ${ty}, ${tx} ${ty}`,
					`L ${tx} ${ty + thickness}`,
					`C ${mid} ${ty + thickness}, ${mid} ${sy + thickness}, ${sx} ${sy + thickness}`,
					"Z",
				].join(" ");
				return (
					<path
						key={`sk-r${index}`}
						class="sk-ribbon"
						d={d}
						aria-label={`${link.source} → ${link.target}: ${link.value}`}
					/>
				);
			});

		const label = (
			node: PlacedNode,
			side: "l" | "r",
			y: number,
		): m.Children => {
			const tx = side === "l" ? x0 - 6 : x1 + NODE_W + 6;
			const anchor = side === "l" ? "end" : "start";
			return (
				<text
					key={`sk-l-${side}-${node.id}`}
					x={tx}
					y={y + 4}
					text-anchor={anchor}
				>
					{truncate(node.name)}
				</text>
			);
		};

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
					{[
						...sources.map((node) => (
							<rect
								key={`sk-s-${node.id}`}
								class="sk-node"
								x={x0}
								y={node.y}
								width={NODE_W}
								height={node.height}
								rx={2}
							/>
						)),
						...targets.map((node) => (
							<rect
								key={`sk-t-${node.id}`}
								class="sk-node"
								x={x1}
								y={node.y}
								width={NODE_W}
								height={node.height}
								rx={2}
							/>
						)),
					]}
				</g>
				<g class="sk-labels">
					{sources.map((node) =>
						label(node, "l", node.y + node.height / 2 - 4),
					)}
					{targets.map((node) =>
						label(node, "r", node.y + node.height / 2 - 4),
					)}
				</g>
			</svg>
		);
	},
} as MithrilJSXComponent<{
	nodes: SankeyNodeInput[];
	links: SankeyLinkInput[];
	title?: string;
}>;
