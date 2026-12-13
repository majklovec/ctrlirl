import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/*
 * Golden tests for every overlay element (phase 5.1): the serialised
 * normalizeProps output over a fixed corpus, and the serialised draw(),
 * editForm() and validate() output for a well-formed element, with a frozen
 * clock and a seeded random so the output is byte-stable. The snapshot lives
 * in test/__snapshots__/overlay_element_golden.json; regenerate deliberately
 * with UPDATE_GOLDEN=1 (an element change that moves the golden is its
 * review artifact).
 *
 * draw() is skipped for the elements that need a real browser (live map,
 * WebRTC). Elements with no schema (group) have nothing to normalise.
 */

// The element modules import the browser i18n module, which touches
// document/window at import time — stub the minimal globals first (the same
// dance as test/overlay_elements.test.ts).
(globalThis as Record<string, unknown>).document = { documentElement: {} };
(globalThis as Record<string, unknown>).window = {
	location: { origin: "http://localhost" },
};
// the WebRTC form builds its sender URL from the page location; bun shares
// globalThis across test files, so the stub is removed again in afterAll
const hadLocation = "location" in globalThis;
const savedLocation = (globalThis as Record<string, unknown>).location;
Object.defineProperty(globalThis, "location", {
	value: {
		origin: "http://localhost:4310",
		protocol: "http:",
		host: "localhost:4310",
		pathname: "/",
		href: "http://localhost:4310/",
	},
	configurable: true,
});

const FROZEN_NOW = 1_900_000_000_000; // 2030-03-18T12:26:40.000Z

/** Deterministic LCG (same constants as the plan's seeded random). */
function seededRandom(seed: number): () => number {
	return () => {
		seed = (seed * 1664525 + 1013904223) % 4294967296;
		return seed / 4294967296;
	};
}

/* loadLibraryFiles() ends in m.redraw(), but mithril's scheduler is only
 * wired when a page is mounted — with none here it would throw. Silence
 * redraw for the duration of the golden (the serialized vnodes never rely
 * on the redraw they schedule). */
const m = (await import("mithril")).default;
const mSavedRedraw = m.redraw;
m.redraw = (() => {}) as typeof m.redraw;

let frozen = false;
const saved: [string, unknown][] = [];
function freezeClock(): void {
	if (frozen) return;
	frozen = true;
	const g = globalThis as Record<string, unknown>;
	saved.push(
		["Date.now", Date.now],
		["Math.random", Math.random],
		["performance.now", performance.now],
	);
	Date.now = () => FROZEN_NOW;
	Math.random = seededRandom(0x5eed);
	performance.now = () => FROZEN_NOW;
	if (typeof (g.performance as { now?: unknown })?.now !== "function") {
		saved.push(["performance", g.performance]);
		g.performance = { now: () => FROZEN_NOW };
	}
}
afterAll(() => {
	if (!frozen) return;
	const g = globalThis as Record<string, unknown>;
	const map: Record<string, unknown> = {};
	for (const [key, value] of saved) map[key] = value;
	Date.now = map["Date.now"] as () => number;
	Math.random = map["Math.random"] as () => number;
	const origPerf = saved.find((s) => s[0] === "performance.now")?.[1];
	if (typeof origPerf === "function")
		performance.now = origPerf as () => number;
	else if ("performance" in map) g.performance = map.performance;
	m.redraw = mSavedRedraw;
	if (hadLocation)
		Object.defineProperty(globalThis, "location", {
			value: savedLocation,
			configurable: true,
		});
	else delete (globalThis as Record<string, unknown>).location;
});

const { elementRegistry } = await import(
	"../server/pages/overlays/frontend/registry"
);
const { resolveElement } = await import("../shared/ui/overlay/element");
type OverlayElement = import("../server/pages/overlays/overlay").OverlayElement;
type PropReaders = import("../server/core/overlay_element").PropReaders;
type VariableValue = import("../server/pages/overlays/overlay").VariableValue;

const COLOR_HEX = /^#[0-9a-f]{6}$/i;

/** The readers the scene normaliser builds (server/pages/overlays/overlay.ts);
 * kept identical here so the golden covers the same coercion the server does. */
function makeReaders(props: Record<string, unknown>): PropReaders {
	return {
		num: (k, fallback, min, max) => {
			const v = Number(props[k]);
			return Number.isFinite(v) && v >= min && v <= max ? v : fallback;
		},
		hex: (k, fallback) =>
			typeof props[k] === "string" && COLOR_HEX.test(props[k])
				? (props[k] as string).toLowerCase()
				: fallback,
		str: (k, fallback, max) =>
			typeof props[k] === "string"
				? max === undefined
					? (props[k] as string)
					: (props[k] as string).slice(0, max)
				: fallback,
		oneOf: (k, allowed, fallback) =>
			allowed.includes(props[k] as never) ? (props[k] as never) : fallback,
		bool: (k) => props[k] === true,
	};
}

/** The same merge the scene normaliser does: keep unknown keys, override the
 * known ones with the schema's safe values. */
function normalizeLikeServer(
	schema: {
		normalizeProps(
			props: Readonly<Record<string, unknown>>,
			read: PropReaders,
		): Record<string, unknown>;
	},
	raw: Record<string, unknown>,
): Record<string, unknown> {
	return { ...raw, ...schema.normalizeProps(raw, makeReaders(raw)) };
}

// ── per-type seeds for the corpus and the well-formed draw ────────────────
// defaultProps alone drives most elements; a few need a value that only a
// caller knows to be valid (URLs, stream ids).
const SEEDED: Record<string, Record<string, unknown>> = {
	iframe: { url: "https://example.com/" },
	chat: { url: "https://example.com/chat" },
	image: { libraryAssetId: "asset-1" },
	video: { libraryAssetId: "asset-1" },
	alert: { kind: "lower_third", headline: "Breaking" },
	alerts: { kind: "lower_third", headline: "Breaking" },
	live_map: { latitude: 52.52, longitude: 13.4 },
	webrtc: { streamId: "stream-1" },
};

/** The fixed junk corpus: every entry exercises a different reader failure. */
const JUNK: Array<[string, Record<string, unknown>]> = [
	["empty", {}],
	["non-object", null as unknown as Record<string, unknown>],
	["numbers-as-strings", { a: "12", b: "NaN" }],
	["out-of-range", { value: 9e9, strokeWidth: -5, speed: 0 }],
	["bad-hex", { fill: "not a colour", color: "#GGHHII", stroke: "#ABC" }],
	["unknown-enum", { direction: "sideways", kind: "nope" }],
	["wrong-types", { text: 42, items: "not-an-array", count: {} }],
	["array-objects", { filters: [null, 1, "x"] }],
];

function baseElement(
	type: string,
	props: Record<string, unknown>,
): OverlayElement {
	return {
		id: "golden-1",
		name: "golden",
		type,
		transform: {
			x: 10,
			y: 20,
			width: 300,
			height: 150,
			rotation: 0,
			opacity: 1,
		},
		visible: true,
		locked: false,
		parentId: null,
		bindings: {},
		props,
	};
}

function editorCtx() {
	return {
		assetUrls: new Map<string, string>(),
		variables: new Map<string, VariableValue>(),
		variableNames: new Map<string, VariableValue>(),
	};
}

function elementProps(e: OverlayElement) {
	return {
		element: e,
		mutate: () => {},
		variables: [],
		eventUrl: (name: string) => `http://localhost/event/${name}`,
		variableUrl: (name: string) => `http://localhost/var/${name}`,
	};
}

/** draw() needs a real browser for these (canvas tile source, WebRTC
 * receiver) — per the plan they are recorded without draw output. */
const SKIP_DRAW = new Set(["live_map", "webrtc"]);

// ── deterministic vnode serialiser ─────────────────────────────────────────

/** Serialise a mithril vnode tree (or any value below it) to a stable
 * string: object keys sorted, handlers and other functions masked to "[fn]"
 * (renaming a callback must not move the golden), Mithril-style keys
 * (tag/key/attrs/children) expanded, cycles cut. */
export function serialize(v: unknown): unknown {
	/** @cycle */
	const walk = (x: unknown, path: Set<unknown>, keyDepth = 1): unknown => {
		if (x === null || x === undefined) return null;
		const t = typeof x;
		if (t === "function") return "[fn]";
		if (t === "string" || t === "boolean" || t === "bigint") return x;
		if (t === "number") return Number.isFinite(x as number) ? x : "NaN";
		if (t === "symbol") return "[symbol]";
		const obj = x as object;
		if (path.has(obj)) return "[cycle]";
		const next = new Set(path).add(obj);
		if (Array.isArray(x)) return x.map((e) => walk(e, next));
		if (x instanceof Map)
			return {
				"~map": [...x.entries()].map(([k2, v2]) => [
					walk(k2, next),
					walk(v2, next),
				]),
			};
		if (x instanceof Set) return { "~set": [...x].map((e) => walk(e, next)) };
		// vnode: {tag, key, attrs, children} — mithril reuses attrs as
		// children when there are none.
		const rec = x as Record<string, unknown>;
		const isVnode =
			typeof rec.tag !== "undefined" && "attrs" in rec && "children" in rec;
		const out: Record<string, unknown> = {};
		for (const k of Object.keys(rec).sort()) {
			if (k === "state" || k === "dom") continue; // mithril instance fields
			const val = rec[k];
			if (k === "children" && rec.attrs && val === rec.attrs) continue;
			out[k] = walk(val, next, k === "attrs" ? 0 : keyDepth);
		}
		if (isVnode) {
			return { "~vnode": walk(rec.tag, next, 0) ?? "fn", ...out };
		}
		// Mithril-style keyed vnode without children alias: still fine flat.
		void keyDepth;
		return out;
	};
	return walk(v, new Set());
}

// ── the golden ─────────────────────────────────────────────────────────────

function buildGolden(): Record<string, unknown> {
	freezeClock();
	const golden: Record<string, unknown> = {};
	for (const type of [...elementRegistry.keys()].sort()) {
		const def = elementRegistry.get(type);
		if (!def) continue; // the loop walks the registry's own keys
		const seeds = SEEDED[type] ?? {};
		const entry: Record<string, unknown> = {};

		// 1. normalizeProps over the fixed corpus (defs double as schemas;
		//    the group def has none)
		const normalise =
			typeof (def as { normalizeProps?: unknown }).normalizeProps === "function"
				? (
						def as unknown as {
							normalizeProps(
								p: Record<string, unknown>,
								r: PropReaders,
							): Record<string, unknown>;
						}
					).normalizeProps
				: undefined;
		if (normalise) {
			const corpus: Record<string, unknown> = {};
			for (const [name, raw] of JUNK) {
				corpus[name] =
					raw === null || typeof raw !== "object"
						? raw
						: normalizeLikeServer(
								{ normalizeProps: normalise },
								{ ...(def.defaultProps ?? {}), ...raw },
							);
			}
			// the well-formed seed: defaults + the type's caller-knowns
			corpus.seeded = normalizeLikeServer(
				{ normalizeProps: normalise },
				{ ...def.defaultProps, ...seeds },
			);
			entry.normalize = corpus;
		}

		// 2. draw(), validate() and editForm() on the well-formed element
		const wellFormed = { ...def.defaultProps, ...seeds };
		const el = baseElement(type, wellFormed);
		if (!SKIP_DRAW.has(type)) {
			try {
				entry.draw = serialize(def.draw(el, editorCtx()));
			} catch (err) {
				entry.draw = `THREW: ${err instanceof Error ? err.message : String(err)}`;
			}
		}
		// validate() reads an element whose props are already resolved
		const resolvedEl: OverlayElement = {
			...el,
			props: resolveElement(el, new Map()).props,
		};
		try {
			entry.validate = serialize(def.validate(resolvedEl));
		} catch (err) {
			entry.validate = `THREW: ${err instanceof Error ? err.message : String(err)}`;
		}
		try {
			entry.editForm = serialize(def.editForm(elementProps(el)));
		} catch (err) {
			entry.editForm = `THREW: ${err instanceof Error ? err.message : String(err)}`;
		}
		entry.handles = def.handles;
		golden[type] = entry;
	}
	return golden;
}

const SNAPSHOT = join(
	import.meta.dir,
	"__snapshots__",
	"overlay_element_golden.json",
);

test("the overlay elements' golden output is stable", () => {
	const golden = buildGolden();
	const serialized = JSON.stringify(golden, null, "\t");
	if (process.env.UPDATE_GOLDEN === "1") {
		mkdirSync(join(import.meta.dir, "__snapshots__"), { recursive: true });
		writeFileSync(SNAPSHOT, `${serialized}\n`);
		console.log(`golden written: ${SNAPSHOT}`);
	}
	const existing = readFileSync(SNAPSHOT, "utf8").trimEnd();
	expect(serialized).toBe(existing);
});
