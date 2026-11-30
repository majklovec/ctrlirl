/*
 * Sentry instrumentation for the control server.
 *
 * Imported as the first import of the server entry point
 * (`server/main.ts`) so the SDK installs its
 * uncaughtException/unhandledRejection handlers before any application
 * module runs, in both source and compiled-binary builds. The dev scripts
 * additionally preload `@sentry/bun/import` for diagnostics-channel tracing
 * when running from source.
 *
 * Without SENTRY_DSN this file is a no-op — the app starts and runs exactly
 * as before. With a DSN, uncaught exceptions, unhandled rejections and
 * sampled traces are reported to the Sentry project; the `service: server`
 * tag keeps control-server events separable from device events in one project.
 */
import * as Sentry from "@sentry/bun";
import package_json from "../package.json";
import { logger } from "../shared/logger";

// The server has a single, fixed role ("server"), so it folds straight into
// the release: `<name>-server@<version>`. SENTRY_RELEASE overrides it.
const release =
	process.env.SENTRY_RELEASE ??
	`${package_json.name}-server@${package_json.version}`;

Sentry.init({
	dsn: process.env.SENTRY_DSN,
	environment: process.env.NODE_ENV ?? "development",
	release,
	tracesSampleRate: process.env.NODE_ENV === "production" ? 0.2 : 1.0,
	initialScope: { tags: { service: "server" } },
});

if (process.env.SENTRY_DSN) {
	logger.info(
		"Sentry error reporting enabled (service: server, release: %s)",
		release,
	);
}
