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

import * as Stream from "node:stream";
import pino from "pino";
import pinoPretty from "pino-pretty";

const isDev =
    (process.env.NODE_ENV === "development" || !process.env.NODE_ENV) &&
    process.stdout.isTTY === true;

/**
 * Tee of the raw JSON output. pino always writes here; the stream is a plain
 * fan-out `Writable` that dispatches each chunk to its subscribers
 * synchronously, so it never buffers (a paused tee would back-pressure and
 * balloon when idle). With no subscriber the cost is one empty loop.
 * `subscribeLoggerOutput` hands chunks out to in-process consumers —
 * currently the warn+ → Sentry bridge in shared/log_sentry.ts. Subscribers
 * parse the JSON themselves (they also pick their own level), which is why
 * the tee stays plain.
 */
type OutputListener = (chunk: Buffer) => void;
const outputListeners = new Set<OutputListener>();
const output = new Stream.Writable({
    write(chunk, _enc, cb) {
        for (const listener of outputListeners) {
            try {
                listener(chunk);
            } catch {
                // one misbehaving subscriber must not break the log stream
            }
        }
        cb();
    },
});

const processLevel = process.env.LOG_LEVEL ?? (isDev ? "debug" : "info");
const prettyStream = isDev
    ? pinoPretty({
          colorize: true,
          translateTime: "SYS:standard",
          ignore: "pid,hostname,service,section",
          // Section travels in the message line ("[led]: …"), not the key block.
          messageFormat: (log, messageKey) => {
              const msg = String(log[messageKey] ?? "");
              return log.section ? `[${log.section}] ${msg}` : msg;
          },
      })
    : undefined;
// stdout carries the same view as before: the pretty render in dev TTY
// mode, JSON lines everywhere else. The in-process tee (which feeds the
// Sentry bridge) is an additional, invisible destination.
const destinations: pino.StreamEntry[] =
    prettyStream !== undefined
        ? [
              { stream: prettyStream, level: "debug" },
              { stream: output, level: "debug" },
          ]
        : [
              { stream: pino.destination(), level: "debug" },
              { stream: output, level: "debug" },
          ];
export const logger = pino(
    {
        level: processLevel,
        base: { service: "ctrlirl" },
        redact: {
            paths: [
                "req.headers.authorization",
                "headers.authorization",
                "token",
            ],
            censor: "[redacted]",
        },
    },
    pino.multistream(destinations),
);

/**
 * Subscribe to every raw JSON line the logger writes. Returns an
 * unsubscribe function.
 */
export const subscribeLoggerOutput = (
    listener: (chunk: Buffer) => void,
): (() => void) => {
    outputListeners.add(listener);
    return () => outputListeners.delete(listener);
};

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
                (real[level] as (m: string, ...a: unknown[]) => void)(
                    msg,
                    ...args,
                );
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
