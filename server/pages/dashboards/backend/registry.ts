/*
 * The dashboards store: the dashboards of every project, kept in memory and
 * written through to the `dashboards` table. A change re-syncs the channel
 * widget hubs and is announced on the project's live topic. The editor's
 * REST API over it is dash_api.ts; widget_input.ts parses what it is sent.
 */
import { definitionSpec } from "../../../../shared/channel_providers/config";
import type {
	ServerDashboard,
	ServerDashboardWidget,
} from "../../../../shared/contracts/wire";
import {
	initWidgetHub,
	syncWidgetHub,
	widgetHubSnapshot,
} from "../../../../shared/registry";
import type { AppDatabase } from "../../../core/db";
import {
	channelsTopic,
	dashboardsTopic,
	event,
	LOCAL_PROJECT_ID,
	type Publish,
	WIDGET_HUB_TOPIC,
} from "../../../core/runtime";
import { dashboards as dashboardsTable } from "../../../core/schema";
import { logger } from "../../../logger";
import { createDashApi } from "./dash_api";
import type { WidgetDevices } from "./widget_input";

interface DashboardRow {
	id: string;
	projectId: string | null;
	name: string;
	color: string | null;
	version: number;
	columns: number;
	widgets: string;
	position: number;
}

/** Ownerless (legacy) dashboards belong to the `local` project. */
const projectOf = (dashboard: ServerDashboard): string =>
	dashboard.project ?? LOCAL_PROJECT_ID;

export function createDashboards({
	db,
	databaseFile,
	publish,
	ownsDevice,
	deviceExists,
	deviceStatus,
	projectChannels,
}: {
	db: AppDatabase | null;
	databaseFile: string;
	publish: Publish;
	/** The projects page's global channel definitions the channel widgets
	 * (chat, chatters, lastchatters, stats) draw their channels from; the hub
	 * re-syncs and pushes `project.channels` frames when they change. */
	projectChannels?: {
		list(projectId: string): readonly { platform: string; channel: string }[];
		onChanged(cb: (projectIds: string[]) => void): () => void;
	};
} & WidgetDevices) {
	const DB_FILE = databaseFile;
	let dashboards: ServerDashboard[] = [];

	/** The in-memory dashboards reloaded from the database, in stored order. */
	function loadDashboards(): ServerDashboard[] {
		if (!db) return [];
		const rows = db
			.select()
			.from(dashboardsTable)
			.orderBy(dashboardsTable.position)
			.all() as DashboardRow[];
		return rows.map((row) => {
			let widgets: ServerDashboardWidget[] = [];
			try {
				widgets = JSON.parse(row.widgets) as ServerDashboardWidget[];
			} catch {
				// Corrupt row: keep the dashboard shell, drop its widgets
				logger.warn(
					{ dashboardId: row.id },
					"Dropping widgets — the stored JSON is unparsable",
				);
			}
			return {
				id: row.id,
				project: row.projectId ?? LOCAL_PROJECT_ID,
				name: row.name,
				color: row.color ?? undefined,
				version: row.version,
				widgets,
				columns: row.columns,
			};
		});
	}

	/** Persist the whole in-memory list (dashboards are small; a full rewrite in
	 * one transaction is simplest and always leaves the table consistent). */
	function saveDashboards(): void {
		if (!db) return;
		try {
			db.transaction((t) => {
				t.delete(dashboardsTable).run();
				if (dashboards.length === 0) return;
				t.insert(dashboardsTable)
					.values(
						dashboards.map((d, i) => ({
							id: d.id,
							projectId: projectOf(d),
							name: d.name,
							color: d.color ?? null,
							version: d.version,
							columns: d.columns,
							widgets: JSON.stringify(d.widgets),
							position: i,
						})),
					)
					.run();
			});
		} catch (err: unknown) {
			logger.error(
				{ err, databaseFile: DB_FILE },
				"Failed to persist dashboards",
			);
		}
	}

	dashboards = loadDashboards();

	/** Channel widget hubs needed by the persisted dashboards; fans out to dashboard viewers. */
	initWidgetHub((msg) => publish(WIDGET_HUB_TOPIC, msg));

	/** A project's channel definitions as hub specs (`<platform>:<channel>`). */
	const specChannelsOf = (project: string): readonly string[] =>
		(projectChannels?.list(project) ?? []).map(definitionSpec);

	/** Re-sync the channel hubs with the persisted dashboards (their channels
	 * come from the projects' global channel definitions) and push the fresh
	 * widget snapshot to every open viewer: a widget added or edited in another
	 * session must warm-start its history immediately instead of waiting for
	 * the next page load. */
	const syncHub = (): void => {
		syncWidgetHub(dashboards, specChannelsOf);
		publish(WIDGET_HUB_TOPIC, event("widget.snapshot", widgetHubSnapshot()));
	};
	syncHub();
	/** A project's global channel definitions changed: re-sync the hubs and
	 * tell every open viewer of that project the new channel list. */
	projectChannels?.onChanged((projectIds) => {
		syncHub();
		for (const projectId of projectIds)
			publish(
				channelsTopic(projectId),
				event("project.channels", {
					channels: projectChannels.list(projectId),
				}),
			);
	});

	/** Push a dashboard change to the project's live dashboards topic, so its
	 * open dashboards (view/edit pages) re-render without a refresh. */
	function broadcastDashboard(d: ServerDashboard): void {
		publish(dashboardsTopic(projectOf(d)), event("dashboards.changed", d));
	}

	/** Persist the list, re-sync the channel hubs, then announce the dashboard. */
	function commit(dashboard: ServerDashboard): void {
		saveDashboards();
		syncHub();
		broadcastDashboard(dashboard);
	}

	/** Dashboards belonging to `project`, in stored order. */
	const dashboardsFor = (project: string) =>
		dashboards.filter((d) => projectOf(d) === project);

	const dashApi = createDashApi(
		{
			list: dashboardsFor,
			find: (project, id) =>
				dashboards.find((d) => d.id === id && projectOf(d) === project),
			add(dashboard) {
				dashboards.push(dashboard);
				commit(dashboard);
			},
			changed: commit,
			remove(project, id) {
				dashboards = dashboards.filter((d) => d.id !== id);
				saveDashboards();
				syncHub();
				publish(
					dashboardsTopic(project),
					event("dashboards.changed", { id, deleted: true }),
				);
			},
		},
		{ ownsDevice, deviceExists, deviceStatus },
	);

	return {
		dashApi,
		dashboardsFor,
		dashboardById: (id: string) => dashboards.find((d) => d.id === id),
	};
}
