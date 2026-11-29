import { describe, expect, it } from "bun:test";
import {
	parseBinds as parsePreviewBinds,
	parseVars as parsePreviewVars,
} from "../server/pages/templates/frontend/preview";
import { parseBinds, parseRootVars } from "../shared/ui/overlay/template_vars";

describe("shared template variable parsers", () => {
	it("ignores commented declarations and preserves valid root-variable order", () => {
		expect(
			parseRootVars(
				"/* :root { --commented: 0 } */ :root { --first: 1px; /* --hidden: 2px */ --second: #fff; }",
			),
		).toEqual([
			["--first", "1px"],
			["--second", "#fff"],
		]);
	});

	it("returns bound slots once in first-seen order", () => {
		const markup =
			'<div data-bind="title"></div><span data-bind="label"></span><b data-bind="title"></b>';
		expect(parseBinds(markup)).toEqual(["title", "label"]);
		expect(parsePreviewBinds(markup)).toEqual(["title", "label"]);
	});

	it("keeps the browser preview's variable parser aligned with the runtime", () => {
		const css = "/* :root { --commented: 0 } */ :root { --accent: red; }";
		expect(parsePreviewVars(css)).toEqual(parseRootVars(css));
	});
});
