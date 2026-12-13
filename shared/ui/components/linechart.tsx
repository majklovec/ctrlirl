/** @jsx m */
/**
 * Shared multi-series line chart (inline SVG, no dependencies).
 *
 * Every series is stretched across the plot width (its own x-domain), so
 * series of differing lengths never overflow; when the x-axis is shown the
 * tick labels are taken from the longest series' `t` values (ms timestamps).
 * Sizing is responsive through a ResizeObserver, falling back to a 260x110
 * viewBox before the first observation.
 */
import m from "mithril";
import type { MithrilJSXComponent } from "../jsx";

export interface ChartSample {
	/** X value — ms timestamp for time series, opaque when the axis is hidden. */
	t: number;
	/** Y value (oldest first). */
	v: number;
}

export interface ChartSeries {
	/** Stable id; also drives the per-series `lc-line-{key}` CSS hook. */
	key: string;
	label: string;
	points: ChartSample[];
}

interface LineChartState {
	width: number | null;
	height: number | null;
	observer: ResizeObserver;
	/** Index of the hovered point along the shared x axis, if any. */
	hoverIdx: number | null;
}

const W_FALLBACK = 260;
const H_FALLBACK = 110;
const M = { left: 44, right: 10, top: 12, bottom: 20 } as const;
const BOTTOM_NO_AXIS = 6;
const GRID_SPACING = 28;
const TICK_MIN_WIDTH = 56;
/** Approximate glyph width for hover labels (0.9rem font) — SVG can't measure text. */
const HOVER_CHAR_WIDTH = 7.8;
const HOVER_PILL_PAD = 4;

function gridLines(
	vertical: number,
	horizontal: number,
	x0: number,
	x1: number,
	y0: number,
	y1: number,
): m.Children {
	const lines: m.Children[] = [];
	for (let i = 0; i <= vertical; i++) {
		const x = x0 + (i * (x1 - x0)) / vertical;
		lines.push(<line key={`v${i}`} x1={x} x2={x} y1={y0} y2={y1} />);
	}
	for (let i = 0; i <= horizontal; i++) {
		const y = y1 - (i * (y1 - y0)) / horizontal;
		lines.push(<line key={`h${i}`} x1={x0} x2={x1} y1={y} y2={y} />);
	}
	return lines;
}

function timeLabel(t: number): string {
	const d = new Date(t);
	const sameDay = d.toDateString() === new Date().toDateString();
	const pad = (n: number) => String(n).padStart(2, "0");
	return sameDay
		? `${pad(d.getHours())}:${pad(d.getMinutes())}`
		: `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Map a mousemove to the nearest sample index, or null when the rendered
 * width is unknown. */
function hoverIndexFromEvent(
	e: MouseEvent,
	w: number,
	x0: number,
	x1: number,
	n: number,
): number | null {
	const rect = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
	if (rect.width <= 0) return null;
	const svgX = ((e.clientX - rect.left) * w) / rect.width;
	const idx = n <= 1 ? 0 : Math.round(((svgX - x0) / (x1 - x0)) * (n - 1));
	return Math.max(0, Math.min(n - 1, idx));
}

/** The axis labels come from the longest series' `t` values. */
function longestSeries(series: ChartSeries[]): ChartSample[] {
	return series.reduce<ChartSample[]>(
		(longest, line) =>
			line.points.length > longest.length ? line.points : longest,
		[],
	);
}

function xTickNodes(
	tickCount: number,
	n: number,
	timeline: ChartSample[],
	xs: (i: number) => number,
	y1: number,
	bottom: number,
): m.Children[] {
	const ticks: m.Children[] = [];
	for (let i = 0; i < tickCount; i++) {
		const idx =
			tickCount === 1 ? 0 : Math.round((i * (n - 1)) / (tickCount - 1));
		ticks.push(
			<text key={`x${i}`} x={xs(idx)} y={y1 + bottom - 5} text-anchor="middle">
				{timeLabel(timeline[idx]?.t ?? 0)}
			</text>,
		);
	}
	return ticks;
}

/** Everything the crosshair and hover decorations need for the current
 * `hoverIdx`: crosshair x position, which side the labels sit on, the per-
 * series pills and the value strings for the bottom readout. */
function hoverNodes(opts: {
	series: ChartSeries[];
	hoverIdx: number | null;
	ys: (v: number) => number;
	xs: (i: number) => number;
	x0: number;
	x1: number;
	y0: number;
	y1: number;
	fmt: (v: number) => string;
}): { hx: number; labelRight: boolean; labels: m.Children[]; parts: string[] } {
	const hx = opts.hoverIdx != null ? opts.xs(opts.hoverIdx) : 0;
	const labelRight = hx <= opts.x0 + (opts.x1 - opts.x0) * 0.65;
	if (opts.hoverIdx == null) return { hx, labelRight, labels: [], parts: [] };
	const { labels, parts } = hoverSeriesNodes({
		...opts,
		hoverIdx: opts.hoverIdx,
		hx,
		labelRight,
	});
	return { hx, labelRight, labels, parts };
}

/** Per-series hover pills + dots at the hovered index; `parts` collects the
 * human-readable values for the bottom readout. */
function hoverSeriesNodes(opts: {
	series: ChartSeries[];
	hoverIdx: number;
	ys: (v: number) => number;
	hx: number;
	y0: number;
	y1: number;
	labelRight: boolean;
	fmt: (v: number) => string;
}): { labels: m.Children[]; parts: string[] } {
	const labels: m.Children[] = [];
	const parts: string[] = [];
	let lastLy = -Infinity;
	for (const line of opts.series) {
		const point = line.points[opts.hoverIdx];
		if (!point) continue;
		const value = `${opts.series.length > 1 ? `${line.label} ` : ""}${opts.fmt(point.v)}`;
		parts.push(value);
		// Skip above the previous label to avoid stacking overlapping values.
		const ly = Math.max(
			opts.y0 + 9,
			lastLy + 15,
			Math.min(opts.y1 - 3, opts.ys(point.v) - 5),
		);
		lastLy = ly;
		const lx = opts.labelRight ? opts.hx + 6 : opts.hx - 6;
		const tw = value.length * HOVER_CHAR_WIDTH + 2 * HOVER_PILL_PAD;
		const rx = opts.labelRight ? lx - HOVER_PILL_PAD : lx - tw + HOVER_PILL_PAD;
		labels.push(
			<g key={`hv-${line.key}`}>
				<rect
					class="lc-hover-bg"
					x={rx}
					y={ly - 10.5}
					width={tw}
					height={14}
					rx={3}
				/>
				<text x={lx} y={ly} text-anchor={opts.labelRight ? "start" : "end"}>
					{value}
				</text>
			</g>,
			<circle
				key={`hd-${line.key}`}
				cx={opts.hx}
				cy={opts.ys(point.v)}
				r={2.5}
			/>,
		);
	}
	return { labels, parts };
}

/** Multi-series line chart; series share the y scale and plot width. */
export const LineChart = {
	oncreate(vnode) {
		const el = vnode.dom as SVGElement;
		vnode.state.width = null;
		vnode.state.height = null;
		vnode.state.hoverIdx = null;
		vnode.state.observer = new ResizeObserver(() => {
			const r = el.getBoundingClientRect();
			const widthChanged =
				r.width > 0 &&
				(vnode.state.width === null ||
					Math.abs(r.width - vnode.state.width) > 0.5);
			const heightChanged =
				r.height > 0 &&
				(vnode.state.height === null ||
					Math.abs(r.height - vnode.state.height) > 0.5);
			if (widthChanged) vnode.state.width = r.width;
			if (heightChanged) vnode.state.height = r.height;
			if (widthChanged || heightChanged) void m.redraw();
		});
		vnode.state.observer.observe(el);
	},
	onremove(vnode) {
		vnode.state.observer.disconnect();
	},
	view: (vnode) => {
		const { series, title, showXAxis = true } = vnode.attrs;
		const points = series.flatMap((line) => line.points);
		if (!points.length) return <svg class="lc" role="img" aria-hidden="true" />;
		const timeline = longestSeries(series);
		const n = timeline.length;

		const w = Math.round(vnode.state?.width ?? W_FALLBACK);
		const h = Math.round(vnode.state?.height ?? H_FALLBACK);
		const bottom = showXAxis ? M.bottom : BOTTOM_NO_AXIS;
		const x0 = M.left,
			x1 = w - M.right;
		const y0 = M.top,
			y1 = h - bottom;
		if (x1 - x0 < 20 || y1 - y0 < 20)
			return <svg class="lc" role="img" aria-hidden="true" />;
		const gridV = Math.max(2, Math.round((x1 - x0) / GRID_SPACING));
		const gridH = Math.max(2, Math.round((y1 - y0) / GRID_SPACING));
		const min = 0;
		const max = Math.max(1, ...points.map((p) => p.v));
		const xs = (i: number) =>
			n <= 1 ? (x0 + x1) / 2 : x0 + (i * (x1 - x0)) / (n - 1);
		const ys = (v: number) => y1 - ((v - min) / (max - min)) * (y1 - y0);
		const fmt = (v: number) => Math.round(v).toLocaleString();
		const tickCount =
			n < 2
				? 1
				: Math.max(2, Math.min(5, n, Math.floor((x1 - x0) / TICK_MIN_WIDTH)));
		const hoverIdx =
			vnode.state?.hoverIdx != null && vnode.state.hoverIdx < n
				? vnode.state.hoverIdx
				: null;
		const onHoverMove = (e: MouseEvent) => {
			const idx = hoverIndexFromEvent(e, w, x0, x1, n);
			if (idx != null && vnode.state.hoverIdx !== idx) {
				vnode.state.hoverIdx = idx;
				void m.redraw();
			}
		};
		const xTicks = xTickNodes(tickCount, n, timeline, xs, y1, bottom);
		const seriesLines = series.map((line) => (
			<polyline
				key={line.key}
				class={`lc-line-${line.key}`}
				points={line.points
					.map((point, index) => [xs(index), ys(point.v)].join(","))
					.join(" ")}
			/>
		));
		// (The former unused bottom readout — hovered timestamp pill — was
		// dead code: it was computed but never rendered; the hovered values
		// already show as per-series pills above.)
		const hover = hoverNodes({ series, hoverIdx, ys, xs, x0, x1, y0, y1, fmt });

		return (
			<svg
				class="lc"
				viewBox={`0 0 ${w} ${h}`}
				role="img"
				aria-label={title}
				onmousemove={onHoverMove}
				onmouseleave={() => {
					if (vnode.state.hoverIdx != null) {
						vnode.state.hoverIdx = null;
						void m.redraw();
					}
				}}
			>
				{[
					<g class="lc-grid">{gridLines(gridV, gridH, x0, x1, y0, y1)}</g>,
					<g class="lc-axis">
						{[
							<text key="max" x={5} y={y0 + 3.5}>
								{fmt(max)}
							</text>,
							<text key="min" x={5} y={y1 + 3.5}>
								{fmt(min)}
							</text>,
						]}
					</g>,
					showXAxis ? <g class="lc-axis">{xTicks}</g> : null,
					<g class="lc-line">{seriesLines}</g>,
					hoverIdx != null ? (
						<g class="lc-hover">
							<line x1={hover.hx} x2={hover.hx} y1={y0} y2={y1} />
							{hover.labels}
						</g>
					) : null,
				]}
			</svg>
		);
	},
} as MithrilJSXComponent<
	{ series: ChartSeries[]; title?: string; showXAxis?: boolean },
	LineChartState
>;
