import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { isPlainObject as isRecord } from "../../../../shared/util";
import type { AppDatabase } from "../../../core/db";
import { LOCAL_PROJECT_ID } from "../../../core/runtime";
import {
	mapPaths,
	mapPoints,
	overlays as overlaysTable,
} from "../../../core/schema";
import { logger } from "../../../logger";
import {
	migrateOverlayBlob,
	normalizeOverlay,
	OVERLAY_SCHEMA_VERSION,
	type Overlay,
	type OverlayElement,
} from "../overlay";

export interface OverlayStore {
	id: string;
	project: string;
	overlay: Overlay;
	updatedAt: number;
}

/** Lightweight row the list page renders (no element/variable payloads). */
export interface OverlaySummary {
	id: string;
	name: string;
	elementCount: number;
	updatedAt: number;
}

/** The registry's stores and operations, as its editor API (registry_api.ts)
 * and its runtime half (registry_runtime.ts) use them. */
export interface OverlayRegistry {
	db: AppDatabase | null;
	stores: Map<string, OverlayStore>;
	/** A project's overlays as list rows, least recently changed first. */
	overlaysFor(project: string): OverlaySummary[];
	/** The project's overlay; a missing or foreign id is the same 404. */
	storeWithOwner(project: string, id: string): OverlayStore;
	/** Refuse (400) when the project already has its maximum of overlays. */
	requireRoom(project: string): void;
	/** Register a new overlay of the project, persist and announce it. */
	addOverlay(project: string, overlay: Overlay): OverlayStore;
	createOverlay(project: string, name: string): OverlayStore;
	patchOverlay(
		project: string,
		id: string,
		patch: { name?: string; elements?: OverlayElement[] },
	): OverlayStore;
	removeOverlay(project: string, id: string): void;
	bumpRev(store: OverlayStore): void;
	/** Check the whole overlay; a failure is a 400 naming the reason. */
	revalidate(overlay: Overlay): void;
	/** Persist and push to the editor and runtime (`listed`: the list rows too). */
	save(store: OverlayStore, options?: { listed?: boolean }): void;
	/** `revalidate`, then `save`: the tail of a change made in place. */
	publishChange(store: OverlayStore, options?: { listed?: boolean }): void;
	/** Publish a frame on one overlay's runtime topic. */
	feedRuntime(overlayId: string, name: string, data: unknown): void;
}

export function persistOverlay(
	db: AppDatabase | null,
	databaseFile: string,
	store: OverlayStore,
): void {
	if (!db) return;
	try {
		const data = JSON.stringify(store.overlay);
		db.insert(overlaysTable)
			.values({
				id: store.id,
				projectId: store.project,
				schemaVersion: OVERLAY_SCHEMA_VERSION,
				data,
				updatedAt: store.updatedAt,
			})
			.onConflictDoUpdate({
				target: overlaysTable.id,
				set: {
					projectId: store.project,
					schemaVersion: OVERLAY_SCHEMA_VERSION,
					data,
					updatedAt: store.updatedAt,
				},
			})
			.run();
	} catch (err: unknown) {
		logger.error({ err, databaseFile }, "Failed to persist overlay");
	}
}

/** Remove the overlay row and its live-map history. */
export function pruneOverlay(
	db: AppDatabase | null,
	databaseFile: string,
	id: string,
): void {
	if (!db) return;
	try {
		db.delete(mapPoints).where(eq(mapPoints.overlayId, id)).run();
		db.delete(mapPaths).where(eq(mapPaths.overlayId, id)).run();
		db.delete(overlaysTable).where(eq(overlaysTable.id, id)).run();
	} catch (err: unknown) {
		logger.error({ err, databaseFile }, "Failed to prune overlay");
	}
}

/** Migrate legacy scenes into standalone overlays, then retire the old table. */
function backfillFromLegacy(db: AppDatabase): void {
	// Legacy-table surgery (sqlite_master, DROP TABLE) — raw on purpose.
	const raw = db.$client;
	const hasLegacy = raw
		.prepare(
			"SELECT name FROM sqlite_master WHERE type='table' AND name='overlay_projects'",
		)
		.get() as { name: string } | null;
	if (!hasLegacy) return;
	const overlayCount = (
		raw.prepare("SELECT count(*) c FROM overlays").get() as { c: number }
	).c;
	if (overlayCount > 0) {
		// already migrated (e.g. a restart) — just retire the legacy table
		raw.exec("DROP TABLE overlay_projects");
		return;
	}
	const rows = raw
		.prepare("SELECT owner, data FROM overlay_projects")
		.all() as { owner: string; data: string }[];
	const insert = raw.prepare(
		"INSERT INTO overlays (id, project_id, schema_version, data, updated_at) VALUES (?, ?, ?, ?, ?)",
	);
	const personalProjectOf = (login: string): string => {
		const user = raw
			.prepare("SELECT id FROM users WHERE login = ?")
			.get(login) as { id: number } | undefined;
		return user ? `personal-${user.id}` : LOCAL_PROJECT_ID;
	};
	for (const row of rows) {
		let project: Record<string, unknown>;
		try {
			project = JSON.parse(row.data);
		} catch {
			continue;
		}
		const canvas = isRecord(project.canvas)
			? project.canvas
			: { width: 1920, height: 1080 };
		const variables = Array.isArray(project.variables) ? project.variables : [];
		const scenes = Array.isArray(project.scenes) ? project.scenes : [];
		const list: Record<string, unknown>[] = scenes.length
			? (scenes as Record<string, unknown>[])
			: [{ name: "Overlay 1", elements: [] }];
		for (const scene of list) {
			try {
				const overlay = normalizeOverlay({
					schemaVersion: OVERLAY_SCHEMA_VERSION,
					name:
						typeof scene.name === "string" && scene.name
							? scene.name
							: "Overlay",
					canvas,
					variables,
					elements: Array.isArray(scene.elements) ? scene.elements : [],
				});
				insert.run(
					randomUUID(),
					personalProjectOf(row.owner),
					OVERLAY_SCHEMA_VERSION,
					JSON.stringify(overlay),
					Date.now(),
				);
			} catch (err: unknown) {
				logger.warn(
					{
						owner: row.owner,
						err: err instanceof Error ? err : undefined,
						reason: err,
					},
					"Dropping a legacy scene on backfill",
				);
			}
		}
	}
	raw.exec("DROP TABLE overlay_projects");
}

export function loadOverlayStores(
	db: AppDatabase | null,
): Map<string, OverlayStore> {
	const stores = new Map<string, OverlayStore>();
	if (!db) return stores;
	backfillFromLegacy(db);
	const rows = db
		.select({
			id: overlaysTable.id,
			projectId: overlaysTable.projectId,
			data: overlaysTable.data,
			updatedAt: overlaysTable.updatedAt,
		})
		.from(overlaysTable)
		.all();
	for (const row of rows) {
		try {
			const { overlay } = migrateOverlayBlob(JSON.parse(row.data));
			stores.set(row.id, {
				id: row.id,
				project: row.projectId ?? LOCAL_PROJECT_ID,
				overlay,
				updatedAt: row.updatedAt,
			});
		} catch (err: unknown) {
			logger.warn(
				{
					overlayId: row.id,
					err: err instanceof Error ? err : undefined,
					reason: err,
				},
				"Dropping unmigratable overlay",
			);
		}
	}
	return stores;
}
