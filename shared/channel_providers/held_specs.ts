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

/** A widget hub's side of the registry refcount, minus the module-specific
 * part: the hub holds exactly the specs of its last `sync`, reports them as
 * its started channels and releases everything on `destroy`. Subclasses add
 * what else the hub needs (`needed`) and what its snapshot shows. */
export class HeldSpecsHub {
	/** Specs this hub currently holds in the registry. */
	protected readonly held: HeldSpecs;
	/** Specs the last `sync` asked for. */
	protected synced: Set<string> = new Set();

	constructor(publish: PublishFn) {
		this.held = new HeldSpecs(publish);
	}

	/** Re-hold what the hub needs (subclasses with extra needs call this). */
	protected reconcile(): void {
		this.held.hold(this.needed());
	}

	/** The specs still needed: the last sync (plus a subclass's own). */
	protected needed(): Set<string> {
		return new Set(this.synced);
	}

	sync(specs: Set<string>): void {
		this.synced = filledSpecs(specs);
		this.reconcile();
	}

	startedChannels(): string[] {
		return this.held.list();
	}

	destroy(): void {
		this.synced = new Set();
		this.held.clear();
	}
}
