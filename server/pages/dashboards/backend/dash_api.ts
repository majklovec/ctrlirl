/*
 * The dashboards editor REST API: `/api/dashboards[/<id>[/duplicate]]`
 * dispatched onto the store. A refusal travels in a 200 body whose `code`
 * says what the status would be; only a create (201) and a version conflict
 * (409) use the status itself.
 */
import { randomUUID } from "node:crypto";
import type {
	ServerDashboard,
	ServerDashboardWidget,
} from "../../../../shared/contracts/wire";
import { ApiError } from "../../../../shared/params";
import {
	DASH_COLUMNS,
	parseColor,
	parseWidgets,
	type WidgetDevices,
} from "./widget_input";

const DASH_PATH_RE =
	/^\/api\/dashboards(?:\/([\w.-]{1,64})(?:\/(duplicate))?)?$/;

/** What the API does to the store's dashboards. */
export interface DashboardStore {
	/** The project's dashboards, in stored order. */
	list(project: string): ServerDashboard[];
	/** A dashboard of the project; another project's does not exist for it. */
	find(project: string, id: string): ServerDashboard | undefined;
	/** Append a new dashboard, then persist and announce it. */
	add(dashboard: ServerDashboard): void;
	/** Persist and announce a dashboard that was changed in place. */
	changed(dashboard: ServerDashboard): void;
	/** Drop a dashboard, then persist and announce the removal. */
	remove(project: string, id: string): void;
}

const refusal = (code: number, message: string): Response =>
	Response.json({ ok: false, error: message, code });
const notAllowed = (): Response => refusal(405, "Method not allowed");
const unknownDashboard = (): Response => refusal(404, "Unknown dashboard");

export function createDashApi(store: DashboardStore, devices: WidgetDevices) {
	/** `/api/dashboards`: the project's list, and the create. */
	async function collection(req: Request, project: string): Promise<Response> {
		if (req.method === "GET")
			return Response.json({ ok: true, dashboards: store.list(project) });
		if (req.method !== "POST") return notAllowed();
		const body = (await req.json()) as {
			name?: unknown;
			color?: unknown;
			widgets?: unknown;
		};
		const name = typeof body.name === "string" ? body.name.trim() : "";
		if (!name) return refusal(400, "Dashboard needs a name");
		const dashboard: ServerDashboard = {
			id: randomUUID(),
			project,
			name,
			color: parseColor(body.color),
			version: 1,
			columns: DASH_COLUMNS,
			widgets: parseWidgets(body.widgets, project, devices),
		};
		store.add(dashboard);
		return Response.json(
			{ ok: true, dashboard, dashboards: store.list(project) },
			{ status: 201 },
		);
	}

	/** `POST /api/dashboards/<id>/duplicate`: a fresh dashboard from a deep
	 * copy of the source, renamed, its version counter restarted. */
	function duplicate(
		req: Request,
		project: string,
		source: ServerDashboard | undefined,
	): Response {
		// The method comes first, so another method is a 405 whatever the id.
		if (req.method !== "POST") return notAllowed();
		if (!source) return unknownDashboard();
		const copy: ServerDashboard = {
			id: randomUUID(),
			project,
			name: `${source.name} (copy)`,
			color: source.color,
			version: 1,
			columns: source.columns,
			widgets: JSON.parse(
				JSON.stringify(source.widgets),
			) as ServerDashboardWidget[],
		};
		store.add(copy);
		return Response.json(
			{ ok: true, dashboard: copy, dashboards: store.list(project) },
			{ status: 201 },
		);
	}

	/** `PUT /api/dashboards/<id>`: replace the name, colour and widgets. */
	async function save(
		req: Request,
		project: string,
		dashboard: ServerDashboard,
	): Promise<Response> {
		const body = (await req.json()) as {
			name?: unknown;
			color?: unknown;
			widgets?: unknown;
			version?: unknown;
		};
		const name = typeof body.name === "string" ? body.name.trim() : "";
		if (!name) return refusal(400, "Dashboard needs a name");
		// Optimistic concurrency: the client must echo the version it based
		// the changes on, or we reject and let it rebase against `current`.
		if (Number(body.version) !== dashboard.version)
			return Response.json(
				{ ok: false, error: "version conflict", current: dashboard },
				{ status: 409 },
			);
		// Applied field by field: a colour or widget list refused below
		// leaves the fields before it changed in memory, unsaved.
		dashboard.name = name;
		// Absent/empty color clears it (the list dot falls back to muted)
		dashboard.color = parseColor(body.color);
		dashboard.widgets = parseWidgets(body.widgets, project, devices, false);
		dashboard.version += 1;
		store.changed(dashboard);
		return Response.json({
			ok: true,
			dashboard,
			dashboards: store.list(project),
		});
	}

	/** `/api/dashboards/<id>`: read, save or delete one dashboard. */
	async function item(
		req: Request,
		project: string,
		id: string,
		dashboard: ServerDashboard | undefined,
	): Promise<Response> {
		if (!["DELETE", "PUT", "GET"].includes(req.method)) return notAllowed();
		if (!dashboard) return unknownDashboard();
		if (req.method === "PUT") return save(req, project, dashboard);
		if (req.method === "GET") return Response.json({ ok: true, dashboard });
		store.remove(project, id);
		return Response.json({ ok: true, dashboards: store.list(project) });
	}

	return async function dashApi(
		req: Request,
		url: URL,
		project: string,
	): Promise<Response> {
		try {
			const match = url.pathname.match(DASH_PATH_RE);
			if (!match) return refusal(404, "Not found");
			const [, id, sub] = match;
			if (!id) return await collection(req, project);
			const dashboard = store.find(project, id);
			if (sub === "duplicate") return duplicate(req, project, dashboard);
			return await item(req, project, id, dashboard);
		} catch (err: unknown) {
			return refusal(
				err instanceof ApiError ? err.code : 500,
				err instanceof Error ? err.message : "Internal error",
			);
		}
	};
}
