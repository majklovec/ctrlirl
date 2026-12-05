/*
 * The device process: brings up the services and the modules, then waits
 * for a signal. client.ts is the entrypoint that regenerates the manifests
 * (source runs) and imports this.
 */
import { i18nReady, t } from "../../shared/i18n";
import { enableSentryLogForwarding } from "../../shared/log_sentry";
import { logger } from "../../shared/logger";
import { initializeSentryClient } from "../instrument";
import { startApiServer } from "./api";
import { CONFIG_FILE, REMOTE_URL, ROLE, STATE_FILE } from "./config";
import { flushLog, logEvent } from "./eventlog";
import { startDeviceMetrics, stopDeviceMetrics } from "./metrics";
import {
	effectiveRole,
	runAutostart,
	startModules,
	stopModules,
} from "./modules";
import { startRemote, stopRemote } from "./remote";

async function main(): Promise<void> {
	await i18nReady;
	// "none": no role selected — the web UI (setup wizard) is up, no module runs.
	logger.info(`ctrlirl device (Bun) — role: ${ROLE ?? "none"}`);
	logger.info(`config: ${CONFIG_FILE}, state: ${STATE_FILE}`);
	// Now that the role is resolved, install Sentry (no-op without SENTRY_DSN);
	// the release embeds the role so reports say which device type crashed.
	initializeSentryClient(ROLE);
	// Forward warn+ process logs to Sentry (no-op without SENTRY_DSN).
	enableSentryLogForwarding();

	let shuttingDown = false;
	const shutdown = async (signal: string) => {
		// A repeated signal (teardown is stuck, user is impatient) force-exits
		// immediately instead of re-entering the graceful path.
		if (shuttingDown) {
			process.exit(1);
		}
		shuttingDown = true;
		logger.info(`Received ${signal}, shutting down`);
		// Stop the metrics reporter before the link drops (a final send would
		// hit a closed socket); before stopRemote so the server keeps the last
		// snapshot it already has (TTL marks it stale, no crash).
		stopDeviceMetrics();
		// Before stopRemote so the control server still receives it
		logEvent("info", "Service", t("log.stopped_signal", { signal }));
		stopRemote();
		// Force-exit if graceful teardown hangs (e.g. a stuck TUN/VIF stop),
		// so Ctrl+C can always stop the process.
		// No `unref`: Bun's `Timeout.unref()` clears the timer, which would
		// disable the force-exit exactly when teardown hangs.
		const forceExit = setTimeout(() => {
			logger.warn("Shut down timed out — forcing exit");
			process.exit(1);
		}, 8000);
		try {
			// A single module's teardown must not turn a graceful Ctrl+C into
			// a hard crash: stopModules/flushLog are best-effort on the way out,
			// so a rejection is logged and we still exit 0.
			try {
				await stopModules();
			} catch (e) {
				logger.warn({ err: e }, "Module stop failed");
			}
			try {
				await flushLog();
			} catch (e) {
				logger.warn({ err: e }, "Log flush failed");
			}
		} finally {
			clearTimeout(forceExit);
		}
		process.exit(0);
	};

	logEvent("info", "Service", t("log.started", { role: ROLE ?? "none" }));

	// The metrics registry must exist before the modules start: their
	// registerMetrics hooks run during startModules and no-op without it.
	startDeviceMetrics(effectiveRole() ?? "none");
	// Modules (in dependency order); signal handlers after, so a signal
	// during start hits the default kill instead of a half-started module.
	await startModules();
	process.on("SIGINT", () => void shutdown("SIGINT"));
	process.on("SIGTERM", () => void shutdown("SIGTERM"));

	await startApiServer();
	if (REMOTE_URL) startRemote();

	// Resume the last run if autostart is enabled (retries until it succeeds)
	runAutostart();
}

main().catch((err) => {
	logger.fatal({ err }, "Fatal error");
	process.exit(1);
});
