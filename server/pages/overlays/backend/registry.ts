/*
 * OBS overlay editor backend: one row per overlay in the `overlays` table,
 * persisted as a JSON blob (the `dashboards.widgets` precedent). An overlay is
 * self-contained — its own canvas, variables and elements. Media lives in the
 * server-side asset library (disk), which elements reference by file id.
 * Mutations go over REST (`/api/overlays…`, handled by `Overlays.api`) and fan
 * out to:
 *   - the editor live feed (the shared `dashboards:<owner>` topic), and
 *   - the runtime feed (`overlay-runtime:<overlayId>`, keyed per overlay)
 *     consumed by the OBS runtime pages (their WS is wired in overlay_routes.ts).
 *
 * Runtime pages are authenticated with the overlay's project token
 * (`?token=…`, resolved to the project and checked against the overlay's
 * project — a device token bound to that project is accepted too) — no
 * cookie, because a Browser Source has no session.
 */

import { randomUUID } from "node:crypto";
import type { AppDatabase } from "../../../core/db";
import {
	dashboardsTopic,
	event,
	overlayRuntimeTopic,
	type Publish,
} from "../../../core/runtime";
import {
	defaultOverlay,
	normalizeOverlay,
	OVERLAY_LIMITS,
	type Overlay,
	type OverlayElement,
} from "../overlay";
import { createOverlayApi } from "./registry_api";
import { createOverlayRuntime } from "./registry_runtime";
import {
	loadOverlayStores,
	type OverlayRegistry,
	type OverlaySummary,
	persistOverlay,
	pruneOverlay,
	type OverlayStore as Store,
} from "./registry_store";

export { overlayRuntimeTopic };
export type { OverlaySummary };

// single ApiError class shared with shared/overlay.ts so `instanceof`
// classification (400 vs 500) works across the module boundary
export { ApiError } from "../../../../shared/params";

import { ApiError } from "../../../../shared/params";

export interface RuntimeOverlay {
	/** The overlay's project (kept so the WS uplink can address the store). */
	project: string;
	overlay: Overlay;
}

export interface Overlays {
	api(req: Request, url: URL, project: string): Promise<Response>;
	/** A project's overlays (lightweight, list-page shape). */
	overlaysFor(project: string): OverlaySummary[];
	/**
	 * The full overlay an OBS runtime page renders, resolved from the
	 * overlay's project id + overlay id; `null` when the project does not
	 * contain an overlay with that id (probes must not leak existence, same
	 * as the runtime page).
	 */
	runtimeOverlay(project: string, overlayId: string): RuntimeOverlay | null;
	/**
	 * The channel specs an overlay's chat elements display, resolved from the
	 * overlay's project id + overlay id; `null` when the project does not
	 * contain an overlay with that id. Used by the standalone chat overlay
	 * WebSocket to know which providers to keep attached.
	 */
	runtimeOverlayChatSpecs(project: string, overlayId: string): string[] | null;
	/**
	 * Project-token-authenticated batch revalue for the variables endpoint
	 * (`GET /overlay/:id/variables?token=…&<name>=<value>…` and
	 * `POST /overlay/:id/variables?token=…` with a JSON `{<name>: value|null}`
	 * body, `token` the project's token). `values` maps variable name → raw
	 * value; `null`/`""` empties the variable to its type's neutral value. The
	 * whole batch lands in one commit and one `overlays.overlay` frame. `null`
	 * when the project has no overlay with `overlayId` (the route 404s —
	 * probes must not leak overlay existence); an empty batch, an unknown name,
	 * or a bad value throws ApiError(404/400).
	 */
	setVariables(
		project: string,
		overlayId: string,
		values: Record<string, unknown>,
	): { status: number; body: Record<string, unknown> } | null;
	/**
	 * Project-token-authenticated universal event trigger for
	 * `GET /overlay/:id/event/<name>?token=…&<name>=<value>…` (`token` the
	 * project's token): publishes an `overlays.event` frame
	 * (`{name, payload}`) on the overlay's runtime topic; the runtime page
	 * routes it to every trigger-driven element (alerts, spin wheel, …) whose
	 * `event` prop equals `name`. Any query values are validated and
	 * type-coerced and ride along in `payload` — the runtime page writes them
	 * into the overlay variables (the `overlays.applyEvent` WS uplink →
	 * `applyEventValues`) only when an element goes on air for it. `null` when
	 * the project has no overlay with `overlayId`; `name` is not
	 * validated against overlay state (it just needs to match an element on
	 * the client).
	 */
	triggerEvent(
		project: string,
		overlayId: string,
		name: string,
		values: Record<string, unknown>,
	): { status: number; body: Record<string, unknown> } | null;
	/**
	 * Project-token-authenticated live-map route history for
	 * `GET /overlay/:id/map-history?token=…` (TODO/09-map.md `keep_history`;
	 * `token` the project's token): every route of an overlay in start
	 * order with its recorded GPS points in time order (the live route
	 * carries `endedAt: null`). Recording is server-side: a variables batch
	 * that updates a keep_history live_map's bound centerPosition variable
	 * records a point into the live `default` route, opening it on the first
	 * fix (a live trace is always visible); a `path.end/<name>` event renames
	 * the live `default` route to `name` (archiving the segment), and the
	 * next fix then starts a fresh `default` route. `null` when the project
	 * has no overlay with `overlayId` (the route 404s, no-leak contract like
	 * the other token endpoints).
	 */
	mapHistory(
		project: string,
		overlayId: string,
	): { status: number; body: Record<string, unknown> } | null;
	/**
	 * The runtime page's `overlays.applyEvent` WS uplink: writes an on-air
	 * event's payload values into the overlay variables (one commit + one
	 * `overlays.overlay` frame). Only reachable from a runtime WS whose open
	 * already passed the token+overlay check. `false` on unknown overlay.
	 */
	applyEventValues(overlayId: string, values: Record<string, unknown>): boolean;
}

export function createOverlays({
	db,
	databaseFile,
	publish,
	projectChannels,
}: {
	db: AppDatabase | null;
	databaseFile: string;
	publish: Publish;
	/** The projects page's global channel definitions — the channels the
	 * overlay chat elements stream (no element names channels any more). */
	projectChannels?: {
		list(projectId: string): readonly {
			platform: string;
			channel: string;
		}[];
	};
}): Overlays {
	const stores = loadOverlayStores(db);

	const summary = (s: Store): OverlaySummary => ({
		id: s.id,
		name: s.overlay.name,
		elementCount: s.overlay.elements.length,
		updatedAt: s.updatedAt,
	});

	const overlaysFor = (project: string): OverlaySummary[] =>
		[...stores.values()]
			.filter((s) => s.project === project)
			.sort((a, b) => a.updatedAt - b.updatedAt)
			.map(summary);

	const storeWithOwner = (project: string, id: string): Store => {
		const store = stores.get(id);
		if (!store || store.project !== project)
			throw new ApiError("Unknown overlay", 404);
		return store;
	};

	/** Re-validate the whole overlay (cross references included) and raise
	 * the validation Error as a 400, so API clients see the reason instead of
	 * a 500. The snapshot restored on a failure is taken here, after the
	 * caller's change: the refused change stays in the in-memory overlay. */
	const revalidate = (overlay: Overlay): void => {
		const snapshot = JSON.stringify(overlay);
		try {
			normalizeOverlay(overlay as unknown as Record<string, unknown>);
		} catch (e) {
			try {
				Object.assign(overlay, JSON.parse(snapshot));
			} catch {
				// best effort only — the throw below is what matters
			}
			throw new ApiError(
				e instanceof Error ? e.message : "overlay is invalid",
				400,
			);
		}
	};

	const commit = (store: Store): void => {
		store.updatedAt = Date.now();
		persistOverlay(db, databaseFile, store);
	};

	// ── event fan-out ────────────────────────────────────────────────────
	/** Editor feed: shared per-project topic (the overlays editor + dashboards
	 * both listen; each page filters frames it doesn't own). */
	const feed = (project: string, name: string, data: unknown): void => {
		publish(dashboardsTopic(project), event(name, data));
	};
	/** Runtime feed: keyed per overlay id so one project's overlays don't feed
	 * each other's OBS pages. */
	const feedRuntime = (
		overlayId: string,
		name: string,
		data: unknown,
	): void => {
		publish(overlayRuntimeTopic(overlayId), event(name, data));
	};
	/** Refresh the project's list page (names, counts). */
	const feedList = (project: string): void => {
		feed(project, "overlays.overlays", { overlays: overlaysFor(project) });
	};
	/** Push one overlay's state to its editor and its runtime page. The
	 * editor feed is a per-project topic serving every overlay at once, so the
	 * frame carries `overlayId` (the runtime topic is already per-overlay, but
	 * keeps the same shape). */
	const feedOverlay = (store: Store): void => {
		const overlay: Overlay = { ...store.overlay };
		feed(store.project, "overlays.overlay", {
			overlayId: store.id,
			overlay,
		});
		feedRuntime(store.id, "overlays.overlay", {
			overlayId: store.id,
			overlay,
		});
	};

	/** Persist an overlay and push it to its editor and runtime page;
	 * `listed` refreshes the project's list rows first (name, element count). */
	const save = (store: Store, { listed = false } = {}): void => {
		commit(store);
		if (listed) feedList(store.project);
		feedOverlay(store);
	};
	/** The tail of a change made in place: check the overlay, then `save`. */
	const publishChange = (
		store: Store,
		options?: { listed?: boolean },
	): void => {
		revalidate(store.overlay);
		save(store, options);
	};

	/** Monotonic counter so editors can drop stale (out-of-order) WS
	 * broadcasts that predate the freshest state they already applied. */
	const bumpRev = (store: Store): void => {
		store.overlay.rev = (store.overlay.rev ?? 0) + 1;
	};

	const requireRoom = (project: string): void => {
		if (overlaysFor(project).length >= OVERLAY_LIMITS.overlaysMax)
			throw new ApiError("Too many overlays");
	};

	/** Register `overlay` as a new overlay of `project`, persist and announce it. */
	function addOverlay(project: string, overlay: Overlay): Store {
		const store: Store = {
			id: randomUUID(),
			project,
			overlay,
			updatedAt: Date.now(),
		};
		stores.set(store.id, store);
		save(store, { listed: true });
		return store;
	}

	/** Create a fresh overlay in `project` and persist it. */
	function createOverlay(project: string, name: string): Store {
		requireRoom(project);
		return addOverlay(project, defaultOverlay(name));
	}

	/** Apply a `{name?, elements?}` patch to one overlay, validate, persist,
	 * fan out. */
	function patchOverlay(
		project: string,
		id: string,
		patch: { name?: string; elements?: OverlayElement[] },
	): Store {
		const store = storeWithOwner(project, id);
		if (patch.name !== undefined) store.overlay.name = patch.name;
		if (patch.elements !== undefined) {
			store.overlay.elements = patch.elements;
			bumpRev(store);
		}
		publishChange(store, { listed: true });
		return store;
	}

	/** Drop an overlay with its live-map history; only the list is refreshed. */
	function removeOverlay(project: string, id: string): void {
		storeWithOwner(project, id);
		stores.delete(id);
		pruneOverlay(db, databaseFile, id);
		feedList(project);
	}

	const registry: OverlayRegistry = {
		db,
		stores,
		overlaysFor,
		storeWithOwner,
		requireRoom,
		addOverlay,
		createOverlay,
		patchOverlay,
		removeOverlay,
		bumpRev,
		revalidate,
		save,
		publishChange,
		feedRuntime,
	};

	return {
		api: createOverlayApi(registry),
		overlaysFor,
		...createOverlayRuntime(registry, projectChannels),
	};
}
