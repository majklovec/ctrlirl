/*
 * The overlay runtime's side of the registry: what an OBS runtime page may
 * do with its project token (no session) — read the overlay, revalue
 * variables, trigger events, read the live-map history — plus the uplink
 * its WebSocket sends when an event goes on air.
 */
import { channelSpec } from "../../../../shared/channel_providers/config";
import { ApiError } from "../../../../shared/params";
import { parseVariableValueInput, type Variable } from "../overlay";
import {
	endLiveMapPath,
	mapHistoryForOverlay,
	recordLiveMapFix,
} from "./registry_map_history";
import type { OverlayRegistry, OverlayStore as Store } from "./registry_store";

type TokenResult = { status: number; body: Record<string, unknown> } | null;

/** The value a variable of `type` is cleared to by a token endpoint. */
const clearedValue = (type: Variable["type"]): Variable["value"] =>
	type === "number"
		? 0
		: type === "boolean"
			? false
			: type === "color"
				? "#000000"
				: "";

export function createOverlayRuntime(
	registry: OverlayRegistry,
	projectChannels:
		| {
				list(
					projectId: string,
				): readonly { platform: string; channel: string }[];
		  }
		| undefined,
) {
	const { db, stores, revalidate, save } = registry;

	function runtimeStore(project: string, overlayId: string): Store | null {
		const store = stores.get(overlayId);
		// project check: a token names only its project's overlays, so a probe
		// with a valid token for a foreign id 404s (no existence leak)
		if (!store || store.project !== project) return null;
		return store;
	}

	/** Validate + type-coerce a value batch against the overlay's variables
	 * WITHOUT mutating: unknown names 404, null/"" → the type's neutral value,
	 * booleans map "true"/"false"/"0"/"1", numbers parse (the
	 * variables-endpoint rules). Returns the resolved `{name: coercedValue}`
	 * pairs. Shared by the variables endpoint (which then applies the result)
	 * and the event trigger endpoint (which ships the result with the frame). */
	function resolveTokenValues(
		store: Store,
		values: Record<string, unknown>,
	): Record<string, unknown> {
		const resolved: Record<string, unknown> = {};
		// names are unique per overlay, so the token endpoint keys on names
		// (ids are internal, names are what triggers match on)
		for (const name of Object.keys(values)) {
			const variable = store.overlay.variables.find((v) => v.name === name);
			if (!variable) throw new ApiError("Unknown variable", 404);
			const raw = values[name];
			// null/"" clears: the type's neutral empty value
			if (raw === null || raw === undefined || raw === "") {
				resolved[name] = clearedValue(variable.type);
				continue;
			}
			// querystring values are strings; map "true"/"false" onto
			// boolean variables (the parser's !!truthy would turn
			// "false" into true)
			let value: unknown = raw;
			if (variable.type === "boolean" && typeof raw === "string") {
				const s = raw.trim().toLowerCase();
				if (s === "true" || s === "1") value = true;
				else if (s === "false" || s === "0") value = false;
				else throw new ApiError(`${variable.name} must be true or false`);
			}
			resolved[name] = parseVariableValueInput(value, variable);
		}
		return resolved;
	}

	/** Apply a token-endpoint value batch to the overlay variables in place
	 * (validate+coerce via `resolveTokenValues` first, so a bad value throws
	 * before any value is applied). */
	function applyTokenValues(
		store: Store,
		values: Record<string, unknown>,
	): void {
		const resolved = resolveTokenValues(store, values);
		for (const [name, value] of Object.entries(resolved)) {
			const variable = store.overlay.variables.find((v) => v.name === name);
			// resolveTokenValues just validated every name and coerced each
			// value to the variable's type — the find can't fail
			if (variable) variable.value = value as Variable["value"];
		}
	}

	function setVariables(
		project: string,
		overlayId: string,
		values: Record<string, unknown>,
	): TokenResult {
		const store = runtimeStore(project, overlayId);
		if (!store) return null;
		if (Object.keys(values).length === 0)
			throw new ApiError("at least one variable is required", 400);
		applyTokenValues(store, values);
		recordLiveMapFix(db, store, values);
		// one commit + one frame for the whole batch, so a live overlay sees
		// all the new values in a single render
		try {
			revalidate(store.overlay);
		} catch {
			// a revalidation failure here means internal cross-references are
			// off in a way the caller can't have caused — keep the endpoint's
			// no-leak contract (bare 404, like an unknown variable)
			throw new ApiError("Not found", 404);
		}
		save(store);
		return {
			status: 200,
			body: { ok: true, variables: store.overlay.variables },
		};
	}

	/** Trigger a universal event through its name (the `<name>` in
	 * `GET /overlay/:id/event/<name>`): the event is pushed to the overlay's
	 * runtime topic as an `overlays.event` frame. Any query values are
	 * validated + type-coerced and shipped in the frame's `payload` — the
	 * runtime page applies them to same-named overlay variables (via the
	 * `overlays.applyEvent` WS uplink → `applyEventValues`) only when an
	 * element goes on air for it, so a queued element's values never clobber
	 * the on-air ones early (and they persist once written). `null` when the
	 * project has no overlay with `overlayId` (the route 404s, same no-leak
	 * contract as the variables endpoint); unknown variable names and bad
	 * values throw ApiError. */
	function triggerEvent(
		project: string,
		overlayId: string,
		name: string,
		values: Record<string, unknown>,
	): TokenResult {
		const store = runtimeStore(project, overlayId);
		if (!store) return null;
		// validate + coerce without touching the overlay: the values travel
		// with the event and land when an element plays it
		const payload = resolveTokenValues(store, values);
		// path.end/<name> also manages the live-map route history server-side
		// (TODO/09-map.md): it renames the live default route; the frame below
		// still reaches the runtime page (the element stamps its status from it)
		if (name.startsWith("path.end/")) endLiveMapPath(db, store, name.slice(9));
		registry.feedRuntime(store.id, "overlays.event", { name, payload });
		return { status: 200, body: { ok: true, name } };
	}

	function mapHistory(project: string, overlayId: string): TokenResult {
		if (!db) return null;
		const store = runtimeStore(project, overlayId);
		if (!store) return null;
		return mapHistoryForOverlay(db, store.id);
	}

	/** The runtime page's `overlays.applyEvent` WS uplink: writes an on-air
	 * event's payload values into the overlay variables (one commit + one
	 * `overlays.overlay` frame). Only reachable from a runtime WS whose `open`
	 * already passed the token+overlay check. Returns `false` on unknown
	 * overlay; unknown variable names still throw (they can't have come from a
	 * validated trigger frame in the first place). */
	function applyEventValues(
		overlayId: string,
		values: Record<string, unknown>,
	): boolean {
		const store = stores.get(overlayId);
		if (!store || Object.keys(values).length === 0) return false;
		applyTokenValues(store, values);
		try {
			revalidate(store.overlay);
		} catch {
			// overlay binding lost against the variable set — surface it (the
			// runtime WS is an authenticated internal client)
			throw new ApiError(
				"overlay validation failed after applying event values",
				500,
			);
		}
		save(store);
		return true;
	}

	return {
		runtimeOverlay: (project: string, overlayId: string) => {
			const store = runtimeStore(project, overlayId);
			if (!store) return null;
			return { project: store.project, overlay: store.overlay };
		},
		runtimeOverlayChatSpecs: (
			project: string,
			overlayId: string,
		): string[] | null => {
			const store = runtimeStore(project, overlayId);
			if (!store) return null;
			// The channels are the project's global channel definitions now —
			// chat elements no longer carry a per-element channel list.
			const specs = new Set<string>();
			for (const { platform, channel } of projectChannels?.list(project) ??
				[]) {
				if (platform && channel) specs.add(channelSpec(platform, channel));
			}
			return [...specs];
		},
		setVariables,
		triggerEvent,
		mapHistory,
		applyEventValues,
	};
}
