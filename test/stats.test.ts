import { describe, expect, test } from "bun:test";
import m from "mithril";
import {
	DEFAULT_SERIES_MINUTES,
	MAX_SERIES_MINUTES,
	parseStatsSpec,
	STATS_EDITOR_FIELDS,
	statsSeriesMinutesFromConfig,
	statsSeriesSamples,
	statsSpecsFromConfig,
} from "../server/pages/dashboards/modules/stats/config";
import {
	currentViewerTotal,
	mergeViewerSeries,
} from "../server/pages/dashboards/modules/stats/series";
import type { StatsLive } from "../server/pages/dashboards/modules/stats/types";
import { visibleWidgetConfigFields } from "@shared/contracts/wire";

describe("stats channel configuration", () => {
	test("stats editor fields render without keyed-fragment holes", () => {
		const fields = visibleWidgetConfigFields(STATS_EDITOR_FIELDS);
		const children = fields.map((field) => {
			const name = typeof field === "string" ? field : field.name;
			return m("label", { key: name }, m("input"));
		});
		expect(() => m("div", children)).not.toThrow();
		// Platform fields are hidden now; only seriesCap remains visible.
		expect(fields).toEqual(["seriesCap"]);
	});

	test("includes a configurable series cap in the editor", () => {
		expect(STATS_EDITOR_FIELDS).toContain("seriesCap");
	});

	test("uses the default history length when config is missing or invalid", () => {
		expect(statsSeriesMinutesFromConfig(undefined)).toBe(
			DEFAULT_SERIES_MINUTES,
		);
		expect(statsSeriesMinutesFromConfig({ seriesCap: "0" })).toBe(
			DEFAULT_SERIES_MINUTES,
		);
		expect(statsSeriesMinutesFromConfig({ seriesCap: "1.5" })).toBe(
			DEFAULT_SERIES_MINUTES,
		);
		expect(
			statsSeriesMinutesFromConfig({
				seriesCap: String(MAX_SERIES_MINUTES + 1),
			}),
		).toBe(DEFAULT_SERIES_MINUTES);
	});

	test("accepts valid configured history lengths in minutes", () => {
		expect(statsSeriesMinutesFromConfig({ seriesCap: "240" })).toBe(240);
	});

	test("converts the minutes-based history length to poll samples", () => {
		// One sample per STATS_POLL_MS, so 60 minutes of 30 s samples is 120.
		expect(statsSeriesSamples(60)).toBe(120);
		expect(statsSeriesSamples(DEFAULT_SERIES_MINUTES)).toBe(
			DEFAULT_SERIES_MINUTES * 2,
		);
	});

	test("exposes Kick, YouTube, and Twitch as hidden config fields", () => {
		// Legacy platform entries are hidden fields now (channels come from
		// project-global definitions).
		expect(STATS_EDITOR_FIELDS.slice(0, 3)).toEqual([
			{ name: "youtube", type: "hidden" },
			{ name: "twitch", type: "hidden" },
			{ name: "kick", type: "hidden" },
		]);
		expect(STATS_EDITOR_FIELDS[3]).toBe("seriesCap");
	});

	test("creates one spec for each configured platform", () => {
		expect(
			statsSpecsFromConfig({
				youtube: "@Creator",
				twitch: "Streamer",
				kick: "Channel",
			}),
		).toEqual(["youtube:@Creator", "twitch:streamer", "kick:channel"]);
	});

	test("ignores the removed singular channel parameter", () => {
		expect(statsSpecsFromConfig({ channel: "OldChannel" })).toEqual([
			null,
			null,
			null,
		]);
	});

	test("parses platform specs without truncating channel references", () => {
		expect(parseStatsSpec("youtube:https://youtube.com/@Creator")).toEqual({
			platform: "youtube",
			channel: "https://youtube.com/@Creator",
		});
		expect(parseStatsSpec("other:channel")).toBeNull();
	});
});

describe("stats viewer totals and chart series", () => {
	test("sums available live viewers and treats offline channels as zero", () => {
		const sample = (
			platform: StatsLive["platform"],
			viewers: number,
			isLive: boolean,
		): StatsLive => ({
			platform,
			channel: "channel",
			viewers,
			isLive,
			at: 1,
			series: [],
		});
		expect(
			currentViewerTotal([
				sample("youtube", 12, true),
				sample("twitch", 0, false),
				sample("kick", 8, true),
			]),
		).toBe(20);
		expect(currentViewerTotal([null, undefined])).toBeNull();
		expect(currentViewerTotal([sample("kick", 8, true), null])).toBeNull();
	});

	test("aligns platform histories and computes a carried-forward total", () => {
		expect(
			mergeViewerSeries(
				[
					{
						key: "youtube",
						label: "YouTube",
						points: [
							{ t: 10, v: 4 },
							{ t: 30, v: 6 },
						],
					},
					{
						key: "twitch",
						label: "Twitch",
						points: [
							{ t: 20, v: 3 },
							{ t: 30, v: 5 },
						],
					},
				],
				"Total",
			),
		).toEqual([
			{
				key: "youtube",
				label: "YouTube",
				points: [
					{ t: 10, v: 4 },
					{ t: 20, v: 4 },
					{ t: 30, v: 6 },
				],
			},
			{
				key: "twitch",
				label: "Twitch",
				points: [
					{ t: 10, v: 0 },
					{ t: 20, v: 3 },
					{ t: 30, v: 5 },
				],
			},
			{
				key: "total",
				label: "Total",
				points: [
					{ t: 10, v: 4 },
					{ t: 20, v: 7 },
					{ t: 30, v: 11 },
				],
			},
		]);
	});
});
