/*
 * The device page's routes, in four groups —
 * the list page (`/`, `/devices/`, `/api/devices`), the device connection
 * WS (`/device`), the device pages (`/d/*`) and the viewer WS
 * (`/d/:id/ws`). The groups stay separate Elysia plugins (their derive /
 * onBeforeHandle hooks are per-plugin) and are composed onto the page's
 * plugin by index.ts during init, which is also where the registry is built
 * and published as the "devices" capability (consumed by the other pages
 * and the module control routes).
 */
import { Elysia } from "elysia";
import {
	notFound,
	originAllowed,
	text,
	upgradeRequired,
} from "../../../../shared/http";
import { modulePage } from "../../../../shared/registry";
import { socketMessage } from "../../../../shared/socket_message";
import { apiErrorResponse, apiGuard } from "../../../core/api";
import {
	authenticatedHandler,
	authenticatedPage,
	unauthenticatedResponse,
} from "../../../core/auth/authenticated";
import type { PageServices, ProjectAccess } from "../../../core/contracts";
import { renderServerMetrics } from "../../../core/metrics";
import {
	READ_ROLES,
	requestedProject,
	scopedProject,
} from "../../../core/project_scope";
import { ID_RE, LOCAL_PROJECT_ID, type WsData } from "../../../core/runtime";
import { socketAdapter } from "../../../core/socket";
import type { DeviceMetricsStore } from "./metrics_store";
import type { createDevices } from "./registry";

type Devices = ReturnType<typeof createDevices>;

/** The device id of a path segment, or the 400 for one that is not an id. */
function parseDeviceId(rawId: string): string | Response {
	let id: string;
	try {
		id = decodeURIComponent(rawId);
	} catch {
		return text("Invalid device id", 400);
	}
	return ID_RE.test(id) ? id : text("Invalid device id", 400);
}

/** A socket whose plugin derived its connection, or the refusal, per request. */
interface ConnectionSocket {
	data: { connection: WsData | Response };
	raw: {
		readyState: number;
		send(message: string): number;
		close(code?: number, reason?: string): void;
		subscribe(topic: string): void;
	};
	close(code?: number, reason?: string): void;
}

/**
 * The socket handlers of a route that serves connections of one `kind`:
 * each hands the registry the adapter of the socket's derived connection.
 */
function socketHandlers(devices: Devices, kind: "device" | "viewer") {
	const connectionOf = (ws: ConnectionSocket): WsData | null => {
		const { connection } = ws.data;
		return connection instanceof Response || connection.kind !== kind
			? null
			: connection;
	};
	return {
		open(ws: ConnectionSocket) {
			const connection = connectionOf(ws);
			if (!connection) return ws.close(1011, `Missing ${kind} connection data`);
			devices.open(socketAdapter(ws, connection));
		},
		message(ws: ConnectionSocket, message: unknown) {
			const connection = connectionOf(ws);
			if (connection)
				devices.message(socketAdapter(ws, connection), socketMessage(message));
		},
		close(ws: ConnectionSocket, code: number, reason: string) {
			const connection = connectionOf(ws);
			if (connection)
				devices.close(socketAdapter(ws, connection), code, reason);
		},
	};
}

/**
 * `GET /metrics` — the Prometheus scrape endpoint. Auth is the project's
 * token (Bearer header or `?token=`), which also scopes the body: the
 * response only contains that project's device snapshots. `--no-auth` mode
 * renders the local project for anyone (the server is LAN-only there).
 */
function metricsRoutes(s: PageServices, store: DeviceMetricsStore) {
	const { auth, config } = s;
	return new Elysia({ name: "control-device-metrics" }).get(
		"/metrics",
		({ request, query }) => {
			const header = request.headers.get("authorization") ?? "";
			const token =
				header.match(/^Bearer\s+(.+)$/i)?.[1] ??
				(typeof query.token === "string" ? query.token : null);
			const project = token
				? auth.projectForToken(token)
				: config.noAuth
					? LOCAL_PROJECT_ID
					: null;
			if (!project)
				return Response.json(
					{ ok: false, error: "Unauthorized" },
					{
						status: 401,
					},
				);
			const body = [renderServerMetrics(), store.render(project)]
				.filter((part) => part.length > 0)
				.join("\n");
			return new Response(body, {
				headers: {
					"content-type": "text/plain; version=0.0.4; charset=utf-8",
				},
			});
		},
	);
}

/* The device list: its page (`/devices/`, also the home page `/`) and the
 * summaries API it reads. */
function deviceListRoutes(s: PageServices, devices: Devices) {
	const { auth, capabilities, frontend } = s;
	const access = capabilities.require<ProjectAccess>("projectAccess");
	const page = authenticatedPage(auth, frontend, "device_list");
	return new Elysia({ name: "control-device-list" })
		.get("/", page)
		.get("/devices/", page)
		.get(
			"/api/devices",
			authenticatedHandler(auth, (request, user) =>
				apiGuard(() => {
					const projectId = scopedProject(
						access,
						new URL(request.url),
						user,
						READ_ROLES,
					);
					return Response.json(devices.summaries(projectId));
				}),
			),
		);
}

function deviceConnectionRoutes(devices: Devices) {
	return new Elysia({ name: "control-device-connection" })
		.derive(({ request, server }) => ({
			connection: devices.deviceConnection(
				request,
				new URL(request.url),
				server?.requestIP(request)?.address ?? "",
			),
		}))
		.onBeforeHandle(({ connection }) =>
			connection instanceof Response ? connection : undefined,
		)
		.get("/device", () => upgradeRequired())
		.ws("/device", socketHandlers(devices, "device"));
}

function devicePageRoutes(s: PageServices, devices: Devices) {
	const { auth, capabilities, frontend } = s;
	const access = capabilities.require<ProjectAccess>("projectAccess");
	const DEVICE_PATH_RE =
		/^\/d\/([^/]+)(?:(\/)(?:(ws)|(settings|setup)(\/)?)?)?$/;
	/** `/d/<id>/<rest>` — `rest` is matched against the module-declared page routes. */
	const DEVICE_SUBPATH_RE = /^\/d\/([^/]+)(\/.+)$/;

	return new Elysia({ name: "control-device-pages" }).all(
		"/d/*",
		authenticatedHandler(auth, (request, user) =>
			apiGuard(() => {
				const url = new URL(request.url);
				const projectId = scopedProject(access, url, user, READ_ROLES);
				const path = url.pathname;
				const sub = path.match(DEVICE_SUBPATH_RE);
				const modulePageName = sub ? modulePage(sub[2]) : undefined;
				if (sub && modulePageName) {
					const id = parseDeviceId(sub[1]);
					if (id instanceof Response) return id;
					if (!devices.deviceIn(projectId, id)) return notFound();
					return frontend.htmlResponse(modulePageName);
				}

				const match = path.match(DEVICE_PATH_RE);
				if (!match) return notFound();
				const [, rawId, slash, ws, page, pageSlash] = match;
				const id = parseDeviceId(rawId);
				if (id instanceof Response) return id;
				const device = devices.deviceIn(projectId, id);
				if (!device) return notFound();

				const base = `/d/${encodeURIComponent(id)}/`;
				if (ws) {
					if (!originAllowed(request)) return text("Origin not allowed", 403);
					return upgradeRequired();
				}
				if (page)
					return pageSlash
						? frontend.htmlResponse(page === "settings" ? "settings" : "setup")
						: Response.redirect(`${base}${page}/`, 308);
				if (!slash) return Response.redirect(base, 308);
				const setupRequired =
					device.status?.setupRequired && !url.searchParams.has("ui");
				return frontend.htmlResponse(setupRequired ? "setup" : "index");
			}),
		),
	);
}

function deviceViewerRoutes(s: PageServices, devices: Devices) {
	const { auth, capabilities } = s;
	const access = capabilities.require<ProjectAccess>("projectAccess");
	const VIEWER_PATH_RE = /^\/d\/([^/]+)\/ws\/?$/;
	type ViewerData = Extract<WsData, { kind: "viewer" }>;

	function viewerConnection(
		request: Request,
		user: string,
	): ViewerData | Response {
		const url = new URL(request.url);
		const projectId = requestedProject(access, url, user);
		try {
			access.requireRole(user, projectId, READ_ROLES);
		} catch (err: unknown) {
			return apiErrorResponse(err);
		}
		const match = url.pathname.match(VIEWER_PATH_RE);
		if (!match) return notFound();
		const id = parseDeviceId(match[1]);
		if (id instanceof Response) return id;
		if (!devices.deviceIn(projectId, id)) return notFound();
		if (!originAllowed(request)) return text("Origin not allowed", 403);
		return { kind: "viewer", id, user };
	}

	const viewerSocket = socketHandlers(devices, "viewer");

	return new Elysia({ name: "control-device-viewers" })
		.derive(({ request }) => {
			const user = auth.userFromRequest(request);
			const connection = user
				? viewerConnection(request, user)
				: unauthenticatedResponse(auth, request);
			return { connection };
		})
		.onBeforeHandle(({ connection }) =>
			connection instanceof Response ? connection : undefined,
		)
		.all("/d/:id/ws", () => upgradeRequired())
		.all("/d/:id/ws/", () => upgradeRequired())
		.ws("/d/:id/ws", viewerSocket)
		.ws("/d/:id/ws/", viewerSocket);
}

/** Compose the groups onto the page's plugin (init-time). */
export function mountDeviceRoutes(
	routes: Elysia,
	s: PageServices,
	devices: Devices,
	metrics: DeviceMetricsStore,
): void {
	routes
		.use(deviceListRoutes(s, devices))
		.use(deviceConnectionRoutes(devices))
		.use(devicePageRoutes(s, devices))
		.use(deviceViewerRoutes(s, devices))
		.use(metricsRoutes(s, metrics));
}
