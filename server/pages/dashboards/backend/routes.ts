/*
 * The dashboards page's routes: the four page HTML routes and the editor
 * REST API. The shared live feed (/dashboards/ws) is core-owned
 * (server/core/live_routes.ts) — it serves the devices and overlays pages
 * too, so it is not part of this slice.
 */
import { Elysia } from "elysia";
import { apiGuard } from "../../../core/api";
import {
	authenticatedHandler,
	authenticatedPage,
} from "../../../core/auth/authenticated";
import type { PageServices, ProjectAccess } from "../../../core/contracts";
import { rolesForMethod, scopedProject } from "../../../core/project_scope";
import type { createDashboards } from "./registry";

type Dashboards = ReturnType<typeof createDashboards>;

export function mountDashboardRoutes(
	routes: Elysia,
	s: PageServices,
	dashboards: Dashboards,
): void {
	const { auth, capabilities, frontend } = s;
	const access = capabilities.require<ProjectAccess>("projectAccess");
	routes
		.get("/dashboards/", authenticatedPage(auth, frontend, "dashboard_list"))
		.get(
			"/dashboards/view/*",
			authenticatedPage(auth, frontend, "dashboard_view"),
		)
		.get(
			"/dashboards/edit/*",
			authenticatedPage(auth, frontend, "dashboard_update"),
		)
		.get(
			"/dashboards/add/*",
			authenticatedPage(auth, frontend, "dashboard_add"),
		)
		.all(
			"/api/dashboards",
			authenticatedHandler(auth, (request, user) =>
				apiGuard(() => {
					const url = new URL(request.url);
					const projectId = scopedProject(
						access,
						url,
						user,
						rolesForMethod(request.method),
					);
					return dashboards.dashApi(request, url, projectId);
				}),
			),
		)
		.all(
			"/api/dashboards/*",
			authenticatedHandler(auth, (request, user) =>
				apiGuard(() => {
					const url = new URL(request.url);
					const projectId = scopedProject(
						access,
						url,
						user,
						rolesForMethod(request.method),
					);
					return dashboards.dashApi(request, url, projectId);
				}),
			),
		);
}
