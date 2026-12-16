/*
 * The dashboard channel widgets render: each one's `body` and `badge` are
 * built and mounted through Mithril into happy-dom. A widget whose vnodes
 * come from a mithril binding the bundle does not carry (a type-only import —
 * the JSX factory `m` is erased from the output) throws while rendering and
 * the widget silently disappears from the dashboard; only a real mount sees
 * that.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { installDom, type TestWindow } from "./fixtures/dom";

type ChannelWidget = {
	id: string;
	body(w: unknown, ctx: unknown): unknown;
	badge(w: unknown, ctx: unknown): unknown;
};

let win: TestWindow;
let restoreDom: (() => void) | undefined;
let mithril: typeof import("mithril");

beforeAll(async () => {
	({ window: win, restore: restoreDom } = installDom());
	mithril = (await import("mithril")).default;
}, 15000);

afterAll(() => {
	restoreDom?.();
});

/** The channel widgets of the generated manifest (device widgets and the
 * deck's fleet widget take another context shape). */
async function channelWidgets(): Promise<ChannelWidget[]> {
	const manifest = (await import("../generated/widgets.frontend"))
		.default as unknown[];
	return manifest.filter(
		(mod): mod is ChannelWidget =>
			typeof mod === "object" &&
			mod !== null &&
			"widgetTypes" in mod &&
			typeof (mod as { body?: unknown }).body === "function" &&
			typeof (mod as { badge?: unknown }).badge === "function",
	);
}

/** A saved widget of one type with the default config. */
function saved(type: string) {
	return {
		id: `w-${type}`,
		deviceId: "",
		type,
		name: type,
		x: 0,
		y: 0,
		w: 4,
		h: 3,
		visible: true,
		config: {},
	};
}

/** The context the dashboard page hands a channel widget: the project's
 * channel definitions and this widget's own channel key. */
const ctx = {
	channel: "kick:cicero_mt",
	channels: [{ platform: "kick", channel: "cicero_mt" }],
};

/** Render one view into a fresh element and hand it back for checks. */
function mount(view: () => unknown): HTMLElement {
	const el = win.document.createElement("div");
	win.document.body.appendChild(el);
	mithril.mount(el, { view });
	return el;
}

function unmount(el: HTMLElement) {
	mithril.mount(el, null);
	el.remove();
}

describe("dashboard channel widgets", () => {
	test("every channel widget mounts its body and badge", async () => {
		const list = await channelWidgets();
		expect(list.length).toBeGreaterThan(0);
		for (const widget of list) {
			const el = mount(() => [
				widget.body(saved(widget.id), ctx),
				widget.badge(saved(widget.id), ctx),
			]);
			expect(el.textContent, `${widget.id} rendered nothing`).not.toBe("");
			unmount(el);
		}
	});

	test("chatters lists one row per channel plus the total", async () => {
		const [chatters] = (await channelWidgets()).filter(
			(w) => w.id === "chatters",
		);
		expect(chatters, "the chatters widget is registered").toBeTruthy();
		const el = mount(() => chatters.body(saved("chatters"), ctx));
		expect(el.querySelectorAll(".chatters-row").length).toBe(2);
		unmount(el);
	});
});
