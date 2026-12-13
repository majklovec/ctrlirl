/*
 * chat backend — the server-side chat hub, one instance for every `chat`
 * widget. Each widget config lists a channel per platform (`youtube`,
 * `twitch`, `tiktok`, `kick`); every filled channel becomes a spec
 * `<platform>:<channel>` the hub keeps attached through the shared provider
 * registry (shared/channel_providers) — one connection per channel across
 * all widget hubs and overlay viewers, refcounted. The providers own the
 * transport and push the platform's `*.chat` events to the dashboard
 * websocket topic; they keep a rolling message history so reconnections
 * don't re-send, and a `seen` set that dedupes message ids across
 * reconnections (shared/channel_providers/base.ts).
 *
 * The widget's `history` config caps how many merged lines the frontend shows
 * and `order` places new messages at the top (newest first, the default) or
 * the bottom (oldest first, like a normal log).
 */

import { channelProviders } from "../../../../../shared/channel_providers/registry";
import type { ChatSnapshot } from "../../../../../shared/channel_providers/types";
import { CHAT_CONFIG_FIELDS, chatSpecsFromConfig } from "./config";

export type { ChatSnapshot } from "../../../../../shared/channel_providers/types";

/**
 * State manager for chat channels across all platforms. The providers live in
 * the shared registry; this hub only refcounts the specs its widgets (and the
 * overlay viewers via `acquire`/`release`) need: `sync(specs)` replaces the
 * widget-held set, `reconcile()` acquires what is new and releases what was
 * dropped.
 */
export class ChatChannelManager {
	#publish: (msg: string) => void;
	/** Specs kept attached by the dashboard widgets (last `sync`). */
	#synced = new Set<string>();
	/** Per-spec viewer reference counts (standalone overlay chat). */
	#refs = new Map<string, number>();
	/** The specs this hub currently holds in the registry (its refcount side). */
	#held = new Set<string>();

	constructor(publish: (msg: string) => void) {
		this.#publish = publish;
	}

	/** The union of specs still needed by dashboard widgets or a viewer. */
	#needed(): Set<string> {
		const out = new Set(this.#synced);
		for (const [spec, n] of this.#refs) if (n > 0) out.add(spec);
		return out;
	}

	/** Acquire the newly needed specs and release the dropped ones in the
	 * registry (the diff against `#held` keeps other hubs' specs attached). */
	#reconcile(): void {
		const needed = this.#needed();
		for (const spec of needed)
			if (!this.#held.has(spec))
				channelProviders.acquire([spec], this.#publish);
		for (const spec of this.#held)
			if (!needed.has(spec)) channelProviders.release([spec]);
		this.#held = new Set(needed);
	}

	sync(specs: Set<string>): void {
		this.#synced = new Set(
			[...specs].filter((spec): spec is string => spec !== null && spec !== ""),
		);
		this.#reconcile();
	}

	/** A viewer (standalone overlay chat) started needing these specs. */
	acquire(specs: string[]): void {
		for (const spec of new Set(specs))
			this.#refs.set(spec, (this.#refs.get(spec) ?? 0) + 1);
		this.#reconcile();
	}

	/** A viewer stopped needing these specs. */
	release(specs: string[]): void {
		for (const spec of new Set(specs)) {
			const n = (this.#refs.get(spec) ?? 0) - 1;
			if (n <= 0) this.#refs.delete(spec);
			else this.#refs.set(spec, n);
		}
		this.#reconcile();
	}

	startedChannels(): string[] {
		return [...this.#held];
	}

	/** Rolling history (newest first) per channel plus transport state. */
	snapshot(): ChatSnapshot {
		const all = channelProviders.snapshot();
		const out: ChatSnapshot = {};
		for (const spec of this.#held) if (all[spec]) out[spec] = all[spec];
		return out;
	}

	destroy(): void {
		this.#synced = new Set();
		this.#refs = new Map();
		for (const spec of [...this.#held]) channelProviders.release([spec]);
		this.#held.clear();
	}
}

/** Widget registration (the backend registry's hub wiring); the core reaches
 * this module only through it, no per-module imports in the core. */
export default {
	id: "chat",
	kind: "widget" as const,
	title: "Chat",
	hub: {
		widgetType: "chat",
		snapshotKey: "chat",
		defaultSize: { w: 3, h: 8 },
		configFields: CHAT_CONFIG_FIELDS,
		channelSpec: chatSpecsFromConfig,
		create: (publish: (msg: string) => void): ChatChannelManager =>
			new ChatChannelManager(publish),
	},
};
