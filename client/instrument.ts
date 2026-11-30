/*
 * Sentry instrumentation for the device client.
 *
 * Imported as the first import of the client entry point
 * (`client/backend/client.ts`) so the SDK installs its
 * uncaughtException/unhandledRejection handlers before any application
 * module runs, in both source and compiled-binary builds. The dev scripts
 * additionally preload `@sentry/bun/import` for diagnostics-channel tracing
 * when running from source.
 *
 * Without SENTRY_DSN this file is a no-op — the app starts and runs exactly
 * as before. With a DSN, uncaught exceptions, unhandled rejections and
 * sampled traces are reported to the Sentry project; the `service: client`
 * tag keeps device events separable from control-server events in one project.
 */
import * as Sentry from "@sentry/bun";
import { logger } from "../shared/logger";

Sentry.init({
	dsn: process.env.SENTRY_DSN,
	environment: process.env.NODE_ENV ?? "development",
	release: process.env.SENTRY_RELEASE,
	tracesSampleRate: process.env.NODE_ENV === "production" ? 0.2 : 1.0,
	initialScope: { tags: { service: "client" } },
});

if (process.env.SENTRY_DSN) {
	logger.info(
		"Sentry error reporting enabled (service: client, release: %s)",
		process.env.SENTRY_RELEASE ?? "unknown",
	);
}
