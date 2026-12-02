/*
 * Device-local HTTP and WebSocket API, composed from page and RPC plugins.
 * The same socket protocol is also spoken by the outbound remote connection.
 */
import { Elysia } from "elysia";
import { createFrontend } from "../../shared/frontend";
import { logger } from "../../shared/logger";
import { pwaRoutes } from "../../shared/pwa";
import { devicePagesPlugin } from "./api/pages";
import { deviceRpcPlugin } from "./api/rpc";
import { API_HOST, API_PORT } from "./config";
import { deviceMetrics } from "./metrics";
import { addStatusSink } from "./push";

export async function createDeviceApiApp() {
	const frontend = await createFrontend();
	return (
		new Elysia({ name: "device-api" })
			.use(pwaRoutes())
			.use(devicePagesPlugin(frontend))
			.use(deviceRpcPlugin())
			// Local scrape endpoint for the same registry the reporter pushes —
			// a LAN operator can point Prometheus straight at a device. Untrusted
			// network? Keep the API port off it (no auth by design, see docs/metrics.md).
			.get("/metrics", () => {
				const metrics = deviceMetrics();
				if (!metrics?.enabled)
					return new Response("metrics disabled", { status: 503 });
				return new Response(metrics.render(), {
					headers: {
						"content-type": "text/plain; version=0.0.4; charset=utf-8",
					},
				});
			})
	);
}

export async function startApiServer(): Promise<void> {
	const app = (await createDeviceApiApp()).listen({
		hostname: API_HOST,
		port: API_PORT,
	});
	const server = app.server;
	if (!server) throw new Error("Elysia failed to start the device API");

	addStatusSink({
		active: () => server.subscriberCount("status") > 0,
		send: (msg) => server.publish("status", msg),
	});

	const url = `ws://${API_HOST}:${server.port}/ws`;
	logger.info(`Web UI on http://${API_HOST}:${server.port}/`);
	logger.info(`WebSocket API listening on ${url}`);
	logger.info(
		`Try:  bunx wscat -c ${url}  then send {"id":1,"method":"status"}`,
	);
}
