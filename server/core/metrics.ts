/**
 * Server-native metrics: the control server's own registry (process info,
 * request latency, live WebSocket connections) plus the Elysia plugin that
 * records request durations. Rendered alongside the device snapshots on
 * `GET /metrics` (pages/devices/backend/routes.ts).
 *
 * `registerServerMetrics` is idempotent — the registry keeps a single
 * definition per name, and the returned handles are the stable accessors
 * (the devices page bumps `wsConnections` on socket open/close).
 */
import { Elysia } from "elysia";
import {
	type CounterHandle,
	type GaugeHandle,
	type HistogramHandle,
	MetricsRegistry,
	renderSample,
} from "../../shared/metrics";

const registry = new MetricsRegistry();

export interface ServerMetrics {
	/** `ctrlirl_server_info{node}` — 1 while the process is up. */
	info: GaugeHandle;
	/** `ctrlirl_server_request_duration_seconds{method,route,status}` */
	requestDuration: HistogramHandle;
	/** `ctrlirl_server_ws_connections{kind}` — device / viewer sockets. */
	wsConnections: GaugeHandle;
	/** `ctrlirl_server_device_reports_rejected_total{reason}` */
	deviceReportsRejected: CounterHandle;
}

let handles: ServerMetrics | null = null;

/** The server registry (also exposed to the /metrics renderer). */
export function serverRegistry(): MetricsRegistry {
	return registry;
}

/**
 * Define the server's native metrics once and return the stable handles.
 * `node` is the identity label (hostname) rendered into
 * `ctrlirl_server_info`.
 */
export function registerServerMetrics(node: string): ServerMetrics {
	if (handles) return handles;
	handles = {
		info: registry.register({
			name: "ctrlirl_server_info",
			help: "Control server process info (1 while up).",
			type: "gauge",
			labelNames: ["node"],
		}) as GaugeHandle,
		requestDuration: registry.register({
			name: "ctrlirl_server_request_duration_seconds",
			help: "HTTP request duration in seconds.",
			type: "histogram",
			labelNames: ["method", "route", "status"],
			buckets: [0.01, 0.05, 0.1, 0.5, 1, 2, 5, 10, 30, 60],
		}) as HistogramHandle,
		wsConnections: registry.register({
			name: "ctrlirl_server_ws_connections",
			help: "Live WebSocket connections, by kind.",
			type: "gauge",
			labelNames: ["kind"],
		}) as GaugeHandle,
		deviceReportsRejected: registry.register({
			name: "ctrlirl_server_device_reports_rejected_total",
			help: "Device metrics reports rejected by the server store.",
			type: "counter",
			labelNames: ["reason"],
		}) as CounterHandle,
	};
	handles.info.set(1, { node });
	return handles;
}

/** The handles, once `registerServerMetrics` has run (null before). */
export function serverMetrics(): ServerMetrics | null {
	return handles;
}

/** Prometheus text of the server-native metrics ("" before registration). */
export function renderServerMetrics(): string {
	const lines = registry.serialize().map((s) => renderSample(s));
	return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

/** Mask a device/numeric path segment so the `route` label stays bounded. */
function routeTemplate(path: string): string {
	return (
		path
			.split("/")
			.map((seg) =>
				/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(seg) ||
				/^[0-9a-f]{16,}$/i.test(seg) ||
				/^\d+$/.test(seg)
					? ":id"
					: seg,
			)
			.join("/") || "/"
	);
}

/**
 * Elysia plugin: `ctrlirl_server_request_duration_seconds` per route.
 * Mount on the app root before/after page routes — lifecycle hooks apply to
 * every route on the instance.
 */
export function httpMetricsPlugin(): [Elysia, Elysia] {
	// Started at onRequest; the request object is alive for exactly one
	// request, so a map keyed by it cannot leak past the response. Two
	// single-hook instances (Elysia's chained-hook typing does not flow a
	// preceding derive into a following onAfterHandle on one instance).
	const starts = new Map<Request, number>();
	const start = new Elysia({ name: "server-metrics-start" }).onRequest(
		({ request }) => {
			starts.set(request, performance.now());
		},
	);
	const end = new Elysia({ name: "server-metrics-end" }).onAfterHandle(
		(ctx) => {
			const { request, path, response } = ctx as {
				request: Request;
				path: string;
				response: unknown;
			};
			const t0 = starts.get(request);
			starts.delete(request);
			const h = serverMetrics();
			if (t0 === undefined || !h) return;
			const status =
				response instanceof Response ? String(response.status) : "0";
			h.requestDuration.observe(Math.max(0, performance.now() - t0) / 1000, {
				method: request.method,
				route: routeTemplate(path),
				status,
			});
		},
	);
	return [start, end];
}
