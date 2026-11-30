/*
 * Log-sink registry for browser-safe shared code. Some shared modules
 * (e.g. `shared/ctrlink_mdns.ts`, `server/pages/.../tts.ts`) are reachable
 * from BOTH the browser-target frontend bundle (shared/frontend.ts) and the
 * backend; pino is Node-only, so those modules log through this registry
 * instead of importing the logger. The registry itself has no Node
 * dependencies, so it stays out of the browser bundle's way.
 *
 * `shared/log_sink.ts` registers the pino-backed sink once, at process
 * start (client + server entry points, test setup) — never from a
 * browser-target entry.
 */
export type LogSink = (
	section: string,
	level: "info" | "warn",
	msg: string,
) => void;
let logSink: LogSink | undefined;
export function setLogSink(sink: LogSink): void {
	logSink = sink;
}
/** The currently registered sink (used by tests to capture and restore). */
export function getLogSink(): LogSink | undefined {
	return logSink;
}
/** Browser-safe, no-ops until `setLogSink` has been called. */
export function logToSink(
	section: string,
	level: "info" | "warn",
	msg: string,
): void {
	logSink?.(section, level, msg);
}
