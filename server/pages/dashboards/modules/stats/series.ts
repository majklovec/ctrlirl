import type { StatsLive } from "./types";

export type { ChartLine as ViewerSeries } from "../../../../../shared/chart_series";
export type { ChartSample as StatsSample } from "../../../../../shared/chart_series";
export { mergeChartSeries as mergeViewerSeries } from "../../../../../shared/chart_series";

export function currentViewerTotal(
	stats: readonly (StatsLive | null | undefined)[],
): number | null {
	const available = stats.filter(
		(sample): sample is StatsLive =>
			sample !== null && sample !== undefined,
	);
	if (available.length === 0 || available.length !== stats.length)
		return null;
	return available.reduce(
		(sum, sample) => sum + (sample.isLive ? sample.viewers : 0),
		0,
	);
}