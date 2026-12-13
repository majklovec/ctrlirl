/*
 * Shared chart-series helpers — the line-chart alignment/total math the
 * dashboard graph widgets (stats viewers, chatters) fold their per-channel
 * histories with. Pure: no package imports.
 */

/** One sample of a charted quantity (epoch ms → value). */
export interface ChartSample {
	t: number;
	v: number;
}

export interface ChartLine {
	key: string;
	label: string;
	points: ChartSample[];
}

interface ChartLineInput {
	key: string;
	label: string;
	points: readonly ChartSample[];
}

/** Align per-channel histories by sample time and append their carried-forward sum. */
export function mergeChartSeries(
	inputs: readonly ChartLineInput[],
	totalLabel: string,
	includeTotal = true,
): ChartLine[] {
	const timeline = [
		...new Set(inputs.flatMap((series) => series.points.map((p) => p.t))),
	].sort((a, b) => a - b);
	if (timeline.length === 0) return [];

	const aligned = inputs.map((series) => {
		const points = [...series.points].sort((a, b) => a.t - b.t);
		let cursor = 0;
		let current = 0;
		return {
			key: series.key,
			label: series.label,
			points: timeline.map((t) => {
				while (cursor < points.length && points[cursor]?.t <= t) {
					current = points[cursor]?.v;
					cursor++;
				}
				return { t, v: current };
			}),
		};
	});
	if (includeTotal)
		aligned.push({
			key: "total",
			label: totalLabel,
			points: timeline.map((t, index) => ({
				t,
				v: aligned.reduce((sum, series) => sum + series.points[index]?.v, 0),
			})),
		});
	return aligned;
}
