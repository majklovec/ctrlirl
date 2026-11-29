import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { parsePosition } from "../../../../shared/ui/overlay/geo";
import type { AppDatabase } from "../../../core/db";
import { mapPaths, mapPoints } from "../../../core/schema";
import type { Overlay, OverlayElement, Variable } from "../overlay";
import type { OverlayStore } from "./registry_store";

type MapHistoryResponse = {
	status: number;
	body: Record<string, unknown>;
} | null;

/** A variable id → the variable (bindings reference variables by id). */
function variableById(overlay: Overlay, id: unknown): Variable | undefined {
	if (typeof id !== "string" || !id) return undefined;
	return overlay.variables.find((variable) => variable.id === id);
}

function keepHistoryMaps(overlay: Overlay): OverlayElement[] {
	return overlay.elements.filter(
		(element) =>
			element.type === "live_map" && element.props.keepHistory === true,
	);
}

/** Find the GPS variable bound to a keep-history map's centre position. */
function gpsVariableName(overlay: Overlay): string | null {
	for (const element of keepHistoryMaps(overlay)) {
		const position = variableById(
			overlay,
			element.bindings["props.centerPosition"]?.variableId,
		);
		if (position) return position.name;
	}
	return null;
}

/** Rename and close the open route for a `path.end/<name>` event. */
export function endLiveMapPath(
	db: AppDatabase | null,
	store: OverlayStore,
	name: string,
): void {
	if (!db || !name || keepHistoryMaps(store.overlay).length === 0) return;
	db.update(mapPaths)
		.set({ name, endedAt: Date.now() })
		.where(
			and(
				eq(mapPaths.overlayId, store.id),
				eq(mapPaths.name, "default"),
				isNull(mapPaths.endedAt),
			),
		)
		.run();
}

/** Record an updated GPS binding in the open default route. */
export function recordLiveMapFix(
	db: AppDatabase | null,
	store: OverlayStore,
	values: Record<string, unknown>,
): void {
	if (!db) return;
	const positionName = gpsVariableName(store.overlay);
	if (!positionName || !(positionName in values)) return;
	const value = store.overlay.variables.find(
		(variable) => variable.name === positionName,
	)?.value;
	const point = parsePosition(value);
	if (!point) return;
	let open = db
		.select({ id: mapPaths.id })
		.from(mapPaths)
		.where(
			and(
				eq(mapPaths.overlayId, store.id),
				eq(mapPaths.name, "default"),
				isNull(mapPaths.endedAt),
			),
		)
		.limit(1)
		.get() as { id: string } | null;
	if (!open) {
		const id = randomUUID();
		db.insert(mapPaths)
			.values({
				id,
				overlayId: store.id,
				name: "default",
				startedAt: Date.now(),
			})
			.run();
		open = { id };
	}
	db.insert(mapPoints)
		.values({
			overlayId: store.id,
			pathId: open.id,
			lat: point.lat,
			lon: point.lon,
			recordedAt: Date.now(),
		})
		.run();
}

/** Load routes in start order and their points in time order. */
export function mapHistoryForOverlay(
	db: AppDatabase | null,
	overlayId: string,
): MapHistoryResponse {
	if (!db) return null;
	const rawPaths = db
		.select({
			id: mapPaths.id,
			name: mapPaths.name,
			started_at: mapPaths.startedAt,
			ended_at: mapPaths.endedAt,
		})
		.from(mapPaths)
		.where(eq(mapPaths.overlayId, overlayId))
		.orderBy(asc(mapPaths.startedAt), asc(mapPaths.name))
		.all() as {
		id: string;
		name: string;
		started_at: number;
		ended_at: number | null;
	}[];
	const paths = rawPaths.map((path) => ({
		...path,
		points: [] as { lat: number; lon: number; at: number }[],
	}));
	const points = db
		.select({
			path_id: mapPoints.pathId,
			lat: mapPoints.lat,
			lon: mapPoints.lon,
			recorded_at: mapPoints.recordedAt,
		})
		.from(mapPoints)
		.where(eq(mapPoints.overlayId, overlayId))
		.orderBy(desc(mapPoints.recordedAt))
		.limit(20000)
		.all() as {
		path_id: string;
		lat: number;
		lon: number;
		recorded_at: number;
	}[];
	const byPath = new Map(paths.map((path) => [path.id, path]));
	for (const point of points.reverse())
		byPath.get(point.path_id)?.points.push({
			lat: point.lat,
			lon: point.lon,
			at: point.recorded_at,
		});
	return {
		status: 200,
		body: {
			ok: true,
			paths: paths.map((path) => ({
				id: path.id,
				name: path.name,
				startedAt: path.started_at,
				endedAt: path.ended_at,
				points: path.points,
			})),
		},
	};
}
