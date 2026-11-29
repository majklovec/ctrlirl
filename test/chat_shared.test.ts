import { describe, expect, test } from "bun:test";
import { DM_RE, decorateText, upgradeEmoteUrl } from "../shared/chat";

describe("shared chat rendering", () => {
	test("escapes text and decorates mentions and direct messages", () => {
		expect(decorateText("@alice <hello>")).toBe(
			'<span class="dm"><b>@alice</b> &lt;hello&gt;</span>',
		);
		expect(decorateText("hi @bob")).toBe("hi <b>@bob</b>");
		expect(DM_RE.test("@alice")).toBe(true);
		expect(DM_RE.test("hi @alice")).toBe(false);
	});

	test("links URLs and escapes query separators", () => {
		expect(decorateText("www.example.com?x=1&y=2.")).toBe(
			'<a href="http://www.example.com?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">www.example.com?x=1&amp;y=2</a>.',
		);
	});

	test("upgrades supported emote URLs and leaves others unchanged", () => {
		expect(upgradeEmoteUrl("https://cdn.7tv.app/emote/abc/1x.webp")).toBe(
			"https://cdn.7tv.app/emote/abc/4x.webp",
		);
		expect(upgradeEmoteUrl("https://example.com/emote.png")).toBe(
			"https://example.com/emote.png",
		);
	});
});
