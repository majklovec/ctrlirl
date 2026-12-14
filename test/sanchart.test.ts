/*
 * Layout tests for the multi-marker SanChart component: renders the real
 * SVG into happy-dom and checks that each marker (stream-day) becomes one
 * column — a marker bar, a header label and one ribbon plus one node per
 * chatter connected to it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installDom, type TestWindow } from "./fixtures/dom";

let win: TestWindow;
let restoreDom: (() => void) | undefined;
let mithril: typeof import("mithril");
let SanChart: typeof import("../shared/ui/components/sanchart")["SanChart"];

afterAll(() => {
	restoreDom?.();
});

beforeAll(async () => {
	({ window: win, restore: restoreDom } = installDom());
	SanChart = (await import("../shared/ui/components/sanchart")).SanChart;
	mithril = (await import("mithril")).default;
}, 15000);

interface Graph {
	nodes: { id: string; name: string }[];
	links: { source: string; target: string; value: number }[];
	markers: string[];
}

function mount(graph: Graph): Element {
	const el = win.document.createElement("div");
	win.document.body.appendChild(el);
	mithril.mount(el, {
		view: () =>
			mithril(SanChart, {
				nodes: graph.nodes,
				links: graph.links,
				markers: graph.markers,
				title: "test",
			}),
	});
	mithril.redraw();
	return el;
}

const GRAPH: Graph = {
	nodes: [
		{ id: "user:u1", name: "Ann" },
		{ id: "user:u2", name: "Bob" },
		{ id: "day:twitch:x:2026-12-13", name: "twitch:x 12/13" },
		{ id: "day:twitch:x:2026-12-14", name: "twitch:x 12/14" },
	],
	links: [
		{ source: "user:u1", target: "day:twitch:x:2026-12-13", value: 5 },
		{ source: "user:u2", target: "day:twitch:x:2026-12-13", value: 2 },
		{ source: "user:u1", target: "day:twitch:x:2026-12-14", value: 3 },
	],
	markers: ["day:twitch:x:2026-12-14", "day:twitch:x:2026-12-13"],
};

describe("SanChart", () => {
	test("renders one column with a marker bar and header per marker", () => {
		const svg = mount(GRAPH).querySelector("svg");
		expect(svg).not.toBeNull();
		expect(svg?.querySelectorAll("rect.sk-marker")).toHaveLength(2);
		const headers = [...(svg?.querySelectorAll("text.sk-header") ?? [])];
		expect(headers).toHaveLength(2);
		// The full stream-day name rides in a <title> tooltip; the label
		// itself is truncated to fit the column.
		const titles = headers.map((t) => t.querySelector("title")?.textContent);
		expect(titles).toContain("twitch:x 12/13");
		expect(titles).toContain("twitch:x 12/14");
		// Columns keep the marker order (12/14 left of 12/13).
		const xs = [...(svg?.querySelectorAll("rect.sk-marker") ?? [])].map((r) =>
			Number(r.getAttribute("x")),
		);
		expect(xs[0]).toBeLessThan(xs[1]!);
	});

	test("one spline ribbon and one node block per chatter link", () => {
		const svg = mount(GRAPH).querySelector("svg");
		expect(svg?.querySelectorAll("path.sk-ribbon")).toHaveLength(3);
		// Every ribbon is a cubic bezier spline.
		for (const ribbon of svg?.querySelectorAll("path.sk-ribbon") ?? []) {
			expect(ribbon.getAttribute("d")).toContain("C");
		}
		// Two lane nodes + three user blocks + two marker bars.
		expect(svg?.querySelectorAll("rect.sk-node")).toHaveLength(7);
		const names = [...(svg?.querySelectorAll("text.sk-lane-name") ?? [])].map(
			(t) => t.textContent,
		);
		expect(names).toContain("Ann");
		expect(names).toContain("Bob");
	});

	test("chatter lanes stack busiest-first", () => {
		const svg = mount(GRAPH).querySelector("svg");
		const names = [...(svg?.querySelectorAll("text.sk-lane-name") ?? [])].map(
			(t) => ({
				name: t.textContent,
				y: Number(t.getAttribute("y")),
			}),
		);
		const ann = names.find((n) => n.name === "Ann");
		const bob = names.find((n) => n.name === "Bob");
		expect(ann).toBeDefined();
		expect(bob).toBeDefined();
		// Ann totals 7 messages (5 + 2), Bob just 3 — Ann sits on top.
		expect(ann!.y).toBeLessThan(bob!.y);
	});

	test("markers without links are skipped", () => {
		const svg = mount({
			...GRAPH,
			markers: [...GRAPH.markers, "day:nowhere:1999-01-01"],
		}).querySelector("svg");
		expect(svg?.querySelectorAll("rect.sk-marker")).toHaveLength(2);
	});

	test("an empty graph renders nothing", () => {
		const empty = mount({ nodes: [], links: [], markers: [] }).querySelector(
			"svg",
		);
		expect(empty).not.toBeNull();
		expect(empty?.querySelectorAll("rect.sk-node, path.sk-ribbon").length).toBe(
			0,
		);
	});
});
