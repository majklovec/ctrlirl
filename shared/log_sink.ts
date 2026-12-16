/*
 * Registers the pino-backed log sink for browser-safe shared modules (see
 * `setLogSink` in shared/logger.ts). Imported by every process entry point
 * and the test setup — never by the browser-target frontend bundle.
 */

import { setLogSink } from "@shared/log_registry";
import { sectionLogger } from "@shared/logger";

setLogSink((section, level, msg) => {
	const log = sectionLogger(section);
	if (level === "warn") log.warn(msg);
	else log.info(msg);
});
