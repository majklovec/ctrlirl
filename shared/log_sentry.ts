/*
 * Forwarding of warn+ process log lines (Pino) to Sentry.
 *
 * This is the `pino-sentry-transport` role from the handoff plan
 * (TODO/Pino Sentry.md, Phase 2) with one deliberate deviation: that
 * package, and pino transports in general, run in a worker thread spawned
 * by `thread-stream`, which a `bun build --compile` bundle (the deployed
 * device binary, the Docker images) cannot resolve at runtime — see the
 * header of shared/logger.ts for the same reason pino-pretty is inline.
 * This bridge instead subscribes to the logger's own JSON output stream
 * (`subscribeLoggerOutput`) on the main thread, so it works identically in
 * source, Docker and compiled-binary runs without a worker.
 *
 * Each warn+ line becomes a Sentry breadcrumb (category `process.log`,
 * level, the message, and the record's structured fields as data — `err`
 * carries its stack). Lines at `error`/`fatal` additionally call
 * `Sentry.captureMessage`, mirroring what the transport does for the top
 * two levels, so `logger.error(...)` surfaces as its own event, not only
 * as a breadcrumb attached to a later issue.
 *
 * Breadcrumbs are bounded (4 KB each) — Sentry's 8 KB event cap stays far
 * away, and no full log record is attached (`withLogRecord` stays off,
 * per the handoff).
 *
 * Without a DSN this module is a no-op: `enableSentryLogForwarding()`
 * returns before touching the SDK, which is also what keeps the compiled
 * binary safe — the SDK's `getClient()` is null until `Sentry.init` ran in
 * `client/instrument.ts` / `server/instrument.ts`.
 */

import * as Sentry from "@sentry/bun";
import { subscribeLoggerOutput } from "@shared/logger";

const MIN_LEVEL = 40; // warn and above
const MAX_TEXT = 4096; // keep each breadcrumb small, well under Sentry limits

/** Pino numeric level → Sentry severity for the five default levels. */
const SEVERITY: Record<number, Sentry.SeverityLevel> = {
	20: "debug",
	30: "info",
	40: "warning",
	50: "error",
	60: "fatal",
};

let installed = false;
/**
 * Installs the warn+ → Sentry bridge. Idempotent; no-op when Sentry is not
 * initialized (no SENTRY_DSN).
 */
export const enableSentryLogForwarding = (): void => {
	if (installed) return;
	if (!Sentry.getClient()) return;
	installed = true;
	let pending = "";
	subscribeLoggerOutput((chunk) => {
		try {
			pending += chunk.toString();
			// A chunk can end mid-line; the tail is completed by the next
			// chunk (pino writes line-delimited JSON in small batches).
			const lines = pending.split("\n");
			pending = lines.pop() ?? "";
			for (const line of lines) {
				if (!line) continue;
				const record = JSON.parse(line) as Record<string, unknown>;
				const level = record.level;
				const msg = record.msg;
				if (typeof level !== "number" || level < MIN_LEVEL) continue;
				if (typeof msg !== "string") continue;
				const severity = SEVERITY[level];
				if (!severity) continue;
				handle(severity, msg, record);
			}
		} catch {
			// The bridge must never take logging down with it.
		}
	});
};

function handle(
	severity: Sentry.SeverityLevel,
	message: string,
	record: Record<string, unknown>,
): void {
	const data: Record<string, unknown> = {};
	// Everything except the framing keys becomes breadcrumb data. `err`
	// keeps its name/message/stack via Sentry's error serialization.
	for (const [key, value] of Object.entries(record)) {
		if (key === "time" || key === "level" || key === "msg") continue;
		data[key] = value;
	}
	const breadcrumb: Sentry.Breadcrumb = {
		category: "process.log",
		level: severity,
		message: message.slice(0, MAX_TEXT),
		...(Object.keys(data).length > 0 ? { data } : {}),
	};
	Sentry.addBreadcrumb(breadcrumb);
	if (severity === "error" || severity === "fatal") {
		Sentry.captureMessage(message.slice(0, MAX_TEXT), severity);
	}
}
