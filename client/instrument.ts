/*
 * Sentry instrumentation for the device client.
 *
 * `client/backend/client.ts` imports this file first so this module loads
 * before any application module, in both source and compiled-binary builds;
 * the dev scripts additionally preload `@sentry/bun/import` for
 * diagnostics-channel tracing when running from source.
 *
 * The device runs under one of several roles, so the release embeds the
 * active role (`<name>-<role>@<version>`) to make it obvious which device
 * type produced a report. The role is only resolved in
 * `client/backend/config.ts` after this file is imported, so `main.ts` calls
 * `initializeSentryClient(ROLE)` once the role is known — that call installs
 * the SDK's global handlers. Without SENTRY_DSN the call is a no-op; with a
 * DSN, uncaught exceptions, unhandled rejections and sampled traces are
 * reported to the Sentry project, and the `service: client` tag keeps device
 * events separable from control-server events in one project.
 *
 * An explicit SENTRY_RELEASE always wins; when no role is set (e.g. the
 * install CLI) the release falls back to `<name>@<version>`.
 */
import * as Sentry from "@sentry/bun";
import package_json from "../package.json";
import { logger } from "../shared/logger";
import type { Role } from "../shared/validate";

export function initializeSentryClient(role?: Role): void {
	if (!process.env.SENTRY_DSN) return;

	const release =
		process.env.SENTRY_RELEASE ??
		`${package_json.name}${role ? `-${role}` : ""}@${package_json.version}`;

	Sentry.init({
		dsn: process.env.SENTRY_DSN,
		environment: process.env.NODE_ENV ?? "development",
		release,
		tracesSampleRate: process.env.NODE_ENV === "production" ? 0.2 : 1.0,
		initialScope: { tags: { service: "client" } },
	});

	logger.info(
		"Sentry error reporting enabled (service: client, release: %s)",
		release,
	);
}
