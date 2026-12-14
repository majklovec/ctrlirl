import { describe, expect, test } from "bun:test";
import { previewEmbedUrl } from "../server/pages/dashboards/modules/preview/embed";

describe("preview embed URLs", () => {
	test("twitch player carries channel, parent and autoplay params", () => {
		expect(previewEmbedUrl("twitch", "SomeChannel", "dash.example")).toBe(
			"https://player.twitch.tv/?channel=SomeChannel&parent=dash.example&autoplay=true&muted=true",
		);
	});

	test("kick player embeds the channel name", () => {
		expect(previewEmbedUrl("kick", "cicero_mt")).toBe(
			"https://player.kick.com/cicero_mt?autoplay=true",
		);
	});

	test("youtube channel id embeds the channel's live player", () => {
		const id = "UC".padEnd(24, "x");
		expect(previewEmbedUrl("youtube", id)).toBe(
			`https://www.youtube.com/embed/live_stream?channel=${id}&autoplay=1&mute=1`,
		);
	});

	test("youtube video id embeds the single video; a handle is not embeddable", () => {
		expect(previewEmbedUrl("youtube", "dQw4w9WgXcQ")).toBe(
			"https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?autoplay=1&mute=1",
		);
		expect(previewEmbedUrl("youtube", "@somehandle")).toBe(null);
	});

	test("tiktok embeds numeric post ids only", () => {
		expect(previewEmbedUrl("tiktok", "6718335390845095173")).toBe(
			"https://www.tiktok.com/player/v1/6718335390845095173?autoplay=1&muted=1",
		);
		expect(previewEmbedUrl("tiktok", "@somehandle")).toBe(null);
	});

	test("empty channels and unknown platforms do not embed", () => {
		expect(previewEmbedUrl("twitch", "")).toBe(null);
		expect(previewEmbedUrl("twitch", "   ")).toBe(null);
		expect(previewEmbedUrl("rumble", "channel")).toBe(null);
	});
});
