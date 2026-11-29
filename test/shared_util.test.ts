import { describe, expect, test } from "bun:test";
import { escapeHtml, escapeHtmlAttribute, isPlainObject } from "../shared/util";

describe("shared utilities", () => {
	test("escapes HTML text without changing quotes", () => {
		expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;\"'");
	});

	test("escapeHtmlAttribute also escapes both quote characters", () => {
		expect(escapeHtmlAttribute(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#039;");
	});

	test("recognizes plain records but not arrays or null", () => {
		expect(isPlainObject({ key: "value" })).toBe(true);
		expect(isPlainObject([])).toBe(false);
		expect(isPlainObject(null)).toBe(false);
	});
});
