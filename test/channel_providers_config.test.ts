import { describe, expect, test } from "bun:test";
import {
	CHANNEL_PLATFORMS,
	channelSpecFor,
	chatterSeriesSamples,
	DEFAULT_CHATTER_SERIES_CAP,
	DEFAULT_CHATTER_SERIES_HOURS,
	DEFAULT_CHATTER_WINDOW_MINUTES,
	MAX_CHATTER_SERIES_CAP,
	MAX_CHATTER_SERIES_HOURS,
	MAX_CHATTER_WINDOW_MINUTES,
	parseChannelSpec,
	parseChatterSeriesHours,
	parseChatterWindow,
} from "@shared/channel_providers/config";
import {
	chattersSeriesCapFromConfig,
	chatterWindowMinutesFromConfig,
	chattersSpecsFromConfig,
	CHATTERS_CONFIG_FIELDS,
} from "../server/pages/dashboards/modules/chatters/config";
import {
	lastChattersSpecsFromConfig,
	lastChattersWindowMinutesFromConfig,
	LASTCHATTERS_CONFIG_FIELDS,
} from "../server/pages/dashboards/modules/lastchatters/config";

describe("shared channel configuration", () => {
	test("lists the four chat platforms", () => {
		expect(CHANNEL_PLATFORMS).toEqual(["youtube", "twitch", "tiktok", "kick"]);
	});

	test("normalizes channels per platform (YouTube keeps its case)", () => {
		expect(channelSpecFor("youtube", " @Creator ")).toBe("youtube:@Creator");
		expect(channelSpecFor("twitch", " Streamer ")).toBe("twitch:streamer");
		expect(channelSpecFor("kick", undefined)).toBeNull();
		expect(channelSpecFor("tiktok", "  ")).toBeNull();
	});

	test("parses specs without truncating channel references", () => {
		expect(parseChannelSpec("youtube:https://youtube.com/@Creator")).toEqual({
			platform: "youtube",
			channel: "https://youtube.com/@Creator",
		});
		expect(parseChannelSpec("other:channel")).toBeNull();
		expect(parseChannelSpec("tiktok:user")).toEqual({
			platform: "tiktok",
			channel: "user",
		});
	});

	test("validates the active-chatter window", () => {
		expect(parseChatterWindow(undefined)).toBe(DEFAULT_CHATTER_WINDOW_MINUTES);
		expect(parseChatterWindow("")).toBe(DEFAULT_CHATTER_WINDOW_MINUTES);
		expect(parseChatterWindow("0")).toBe(DEFAULT_CHATTER_WINDOW_MINUTES);
		expect(parseChatterWindow("abc")).toBe(DEFAULT_CHATTER_WINDOW_MINUTES);
		expect(parseChatterWindow(String(MAX_CHATTER_WINDOW_MINUTES + 1))).toBe(
			DEFAULT_CHATTER_WINDOW_MINUTES,
		);
		expect(parseChatterWindow("5")).toBe(5);
		expect(parseChatterWindow(" 90 ")).toBe(90);
	});

	test("validates the chatter history length in hours", () => {
		expect(parseChatterSeriesHours(undefined)).toBe(DEFAULT_CHATTER_SERIES_HOURS);
		expect(parseChatterSeriesHours("")).toBe(DEFAULT_CHATTER_SERIES_HOURS);
		expect(parseChatterSeriesHours("0")).toBe(DEFAULT_CHATTER_SERIES_HOURS);
		expect(parseChatterSeriesHours("abc")).toBe(DEFAULT_CHATTER_SERIES_HOURS);
		expect(parseChatterSeriesHours("1.5")).toBe(DEFAULT_CHATTER_SERIES_HOURS);
		expect(
			parseChatterSeriesHours(String(MAX_CHATTER_SERIES_HOURS + 1)),
		).toBe(DEFAULT_CHATTER_SERIES_HOURS);
		expect(parseChatterSeriesHours("6")).toBe(6);
		expect(parseChatterSeriesHours(" 168 ")).toBe(168);
	});

	test("counts one per-minute sample per minute of history", () => {
		expect(chatterSeriesSamples(DEFAULT_CHATTER_SERIES_HOURS)).toBe(
			DEFAULT_CHATTER_SERIES_CAP,
		);
		expect(chatterSeriesSamples(MAX_CHATTER_SERIES_HOURS)).toBe(
			MAX_CHATTER_SERIES_CAP,
		);
	});
});

describe("chatters widget configuration", () => {
	test("includes the chatter window and series cap in the widget config fields", () => {
		expect(CHATTERS_CONFIG_FIELDS).toContain("chatterWindow");
		expect(CHATTERS_CONFIG_FIELDS).toContain("seriesCap");
		// Legacy platform entries are hidden fields (the channels come from
		// project-global definitions now).
		expect([...CHATTERS_CONFIG_FIELDS].slice(0, 4)).toEqual(
			CHANNEL_PLATFORMS.map((platform) => ({ name: platform, type: "hidden" })),
		);
	});

	test("reads the window from the widget config", () => {
		expect(chatterWindowMinutesFromConfig(undefined)).toBe(
			DEFAULT_CHATTER_WINDOW_MINUTES,
		);
		expect(chatterWindowMinutesFromConfig({ chatterWindow: "15" })).toBe(15);
	});

	test("reads the history length from the widget config in hours", () => {
		expect(chattersSeriesCapFromConfig(undefined)).toBe(
			DEFAULT_CHATTER_SERIES_CAP,
		);
		expect(chattersSeriesCapFromConfig({ seriesCap: "12" })).toBe(
			chatterSeriesSamples(12),
		);
		expect(chattersSeriesCapFromConfig({ seriesCap: "-3" })).toBe(
			DEFAULT_CHATTER_SERIES_CAP,
		);
	});

	test("creates one spec per configured platform channel", () => {
		expect(
			chattersSpecsFromConfig({
				youtube: "@Creator",
				twitch: "Streamer",
				kick: "",
			}),
		).toEqual(["youtube:@Creator", "twitch:streamer", null, null]);
	});
});
describe("lastchatters widget configuration", () => {
	test("includes the time window in the widget config fields", () => {
		expect(LASTCHATTERS_CONFIG_FIELDS).toContain("window");
		// Legacy platform entries are hidden fields now.
		expect([...LASTCHATTERS_CONFIG_FIELDS].slice(0, 4)).toEqual(
			CHANNEL_PLATFORMS.map((platform) => ({ name: platform, type: "hidden" })),
		);
	});

	test("reads the window from the widget config", () => {
		expect(lastChattersWindowMinutesFromConfig(undefined)).toBe(
			DEFAULT_CHATTER_WINDOW_MINUTES,
		);
		expect(lastChattersWindowMinutesFromConfig({ window: "10" })).toBe(10);
		expect(lastChattersWindowMinutesFromConfig({ window: "x" })).toBe(
			DEFAULT_CHATTER_WINDOW_MINUTES,
		);
	});

	test("creates one spec per configured platform channel", () => {
		expect(
			lastChattersSpecsFromConfig({ twitch: "Streamer", kick: "Channel" }),
		).toEqual([null, "twitch:streamer", null, "kick:channel"]);
	});
});
