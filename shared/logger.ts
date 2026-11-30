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

/**
 * A fixed-`section` child logger. Emissions pass through
 * `setLogCapture` when a capture is installed (tests), otherwise straight
 * to pino. The cached map keeps a stable identity per section.
 */
export type SectionLevel = "debug" | "info" | "warn" | "error";
type SectionEmit = (msg: string, ...args: unknown[]) => void;
export type SectionLogger = {
	debug: SectionEmit;
	info: SectionEmit;
	warn: SectionEmit;
	error: SectionEmit;
};
export type LogCapture = (
	section: string,
	level: SectionLevel,
	msg: string,
	args: unknown[],
) => void;
let logCapture: LogCapture | undefined;
/** Install a capture that intercepts every `sectionLogger` emission. */
export const setLogCapture = (capture: LogCapture | undefined): void => {
	logCapture = capture;
};
const sectionLoggers = new Map<string, SectionLogger>();
export const sectionLogger = (section: string): SectionLogger => {
	let api = sectionLoggers.get(section);
	if (!api) {
		const real = logger.child({ section });
		const make =
			(level: SectionLevel) =>
			(msg: string, ...args: unknown[]): void => {
				if (logCapture) {
					logCapture(section, level, msg, args);
					return;
				}
				(real[level] as (m: string, ...a: unknown[]) => void)(msg, ...args);
			};
		api = {
			debug: make("debug"),
			info: make("info"),
			warn: make("warn"),
			error: make("error"),
		};
		sectionLoggers.set(section, api);
	}
	return api;
};
