/**
 * stats widget — local wire/state types. The channel vocabulary (specs,
 * publish fn, event frame, config fields) comes from the shared channel
 * layer; this file adds the stats-specific shapes.
 */

import type { StatsPlatform } from "./config";

export {
	eventFrame,
	type ChannelSpecs,
	type PublishFn,
	type WidgetConfigField,
} from "../../../../../shared/channel_providers/types";

import type { ChartSample } from "../../../../../shared/chart_series";

/** One viewer-count sample for the line chart (oldest first). */
export type StatsSample = ChartSample;

/** Latest stats sample for one platform channel. */
export interface StatsLive {
    platform: StatsPlatform;
    channel: string;
    viewers: number;
    isLive: boolean;
    title?: string;
    category?: string;
    followers?: number;
    startTime?: number;
    at: number;
    series: StatsSample[];
}

/** One channel's live state fragment on the wire. */
export interface ChannelLive {
    stats?: StatsLive | null;
}
