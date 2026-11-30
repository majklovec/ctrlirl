/*
 * Structured runtime logging (Pino) for the device client and the control
 * server. The in-app event log (client/backend/eventlog.ts) is the
 * operator-facing view of what the device did; this logger is the process
 * log (stdout) behind it — diagnostics, errors and the same events.
 *
 * Level: LOG_LEVEL env var, default "info" (the `--debug` flag of both
 * processes sets it to "debug" at startup). Dev mode (NODE_ENV not set to
 * "production" and not TTY-less) prints through pino-pretty; production
 * emits JSON lines for log collectors. `service: "ctrlirl"` tags every line.
 *
 * pino-pretty runs as an *inline* destination stream, never through
 * `pino.transport()` — transports spawn a thread-stream worker thread that a
 * `bun build --compile` bundle cannot resolve at runtime.
 */

import pino from "pino";
import pinoPretty from "pino-pretty";

const isDev =
	(process.env.NODE_ENV === "development" || !process.env.NODE_ENV) &&
	process.stdout.isTTY === true;

export const logger = pino(
	{
		level: process.env.LOG_LEVEL ?? (isDev ? "debug" : "info"),
		base: { service: "ctrlirl" },
		redact: {
			paths: ["req.headers.authorization", "headers.authorization", "token"],
			censor: "[redacted]",
		},
	},
	isDev
		? pinoPretty({
				colorize: true,
				translateTime: "SYS:standard",
				ignore: "pid,hostname,service,section",
				// Section travels in the message line ("[led]: …"), not the key block.
				messageFormat: (log, messageKey) => {
					const msg = String(log[messageKey] ?? "");
					return log.section ? `[${log.section}]: ${msg}` : msg;
				},
			})
		: undefined,
);

/** Child logger with a fixed `section` binding (the event-log section name). */
export const sectionLogger = (section: string): pino.Logger =>
	logger.child({ section });
