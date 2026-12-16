/*
 * The channel specs one widget hub keeps attached in the shared provider
 * registry. The registry refcounts across hubs; this is one hub's side of
 * the count: it acquires a spec once when the hub starts needing it and
 * releases it once when the hub stops.
 */
import { channelProviders } from "@shared/channel_providers/registry";
import type { PublishFn } from "@shared/channel_providers/types";

/** The specs of a hub sync that name a channel (a widget without one
 * contributes `null` or an empty spec). */
export const filledSpecs = (specs: Iterable<string | null>): Set<string> =>
	new Set(
		[...specs].filter((spec): spec is string => spec !== null && spec !== ""),
	);

export class HeldSpecs {
	#publish: PublishFn;
	#held = new Set<string>();

	constructor(publish: PublishFn) {
		this.#publish = publish;
	}

	/** Hold exactly `needed`: acquire what is new, then release what was dropped. */
	hold(needed: ReadonlySet<string>): void {
		for (const spec of needed)
			if (!this.#held.has(spec))
				channelProviders.acquire([spec], this.#publish);
		for (const spec of this.#held)
			if (!needed.has(spec)) channelProviders.release([spec]);
		this.#held = new Set(needed);
	}

	/** Release everything. */
	clear(): void {
		this.hold(new Set());
	}

	/** The held specs, in the order they were asked for. */
	list(): string[] {
		return [...this.#held];
	}
}
