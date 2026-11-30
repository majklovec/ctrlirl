Your request to "use and refactor the Pino logger" for `ctrlirl` makes sense—the repository currently relies on a hand‑rolled event log (`logEvent`) and scattered `console.*` calls, with no structured logging layer. Introducing Pino would give you consistent, performant, structured logs across both the device client and the control server, while still preserving the in‑app event log that powers the web UI.

Below is a concrete refactor plan, grounded in the actual code you have today.

---

## 1. What the logging looks like today

| Area               | Current implementation                                                                                                        | Where                        |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| **Event log (UI)** | A custom in‑memory array (`entries`) with `logEvent(level, section, message)`, persisted to `LOG_FILE` and pushed to clients. | `client/backend/eventlog.ts` |
| **Ad‑hoc logging** | Direct `console.warn` / `console.error` calls (e.g., when writing the log file fails, when a broadcast fails).                | `eventlog.ts`, `push.ts`     |
| **Log shape**      | `LogEntry` (`id, at, level, section, message, count`) defined in `shared/log_messages.ts`.                                    | `shared/log_messages.ts`     |
| **Dependencies**   | No `pino` in `package.json`; logging is entirely custom.                                                                      | `package.json`               |

The goal is to keep the UI‑facing event log intact while using Pino as the **single logging backend** for all runtime diagnostics, and to unify the two sides (client + server) under one logger configuration.

---

## 2. Refactor plan

### 2.1 Add Pino (and a pretty transport for development)

```bash
bun add pino
bun add -d pino-pretty
```

Add them to `package.json`:

```jsonc
// package.json (excerpt)
"dependencies": {
  // … existing deps
  "pino": "^10.3.1"
},
"devDependencies": {
  // … existing devDeps
  "pino-pretty": "^13.0.0"
}
```

### 2.2 Create a central Pino logger

Place it in a shared location so both client and server can import it—for example `shared/logger.ts` (or `client/backend/logger.ts` if you prefer to keep it client‑only).

```ts
// shared/logger.ts
import pino from "pino";
import { LOG_FILE } from "./config"; // adjust for client/server

const isDev = process.env.NODE_ENV !== "production";

export const logger = pino({
    level: process.env.LOG_LEVEL ?? (isDev ? "debug" : "info"),
    base: { service: "ctrlirl" }, // adds `service` to every log line
    transport: isDev
        ? {
              target: "pino-pretty",
              options: {
                  colorize: true,
                  translateTime: "SYS:standard",
                  ignore: "pid,hostname",
              },
          }
        : undefined, // production → plain JSON to stdout
    // Redact any sensitive fields you never want in logs
    redact: {
        paths: ["socket", "req.headers.authorization"],
        remove: true,
    },
});

/** Create a child logger with a fixed `section` binding. */
export const sectionLogger = (section: string) => logger.child({ section });
```

**Why this shape?**

-   **`level`** is controlled by an environment variable (`LOG_LEVEL`) so you can raise verbosity without code changes.
-   **`transport`** uses `pino-pretty` only in development; production emits JSON (ideal for shipping to a log aggregator).
-   **`base`** tags every line with `service: "ctrlirl"`.
-   **`redact`** prevents sensitive fields from ever reaching the log output.
-   **`sectionLogger`** lets you replace the `section` argument of the old `logEvent` with a child logger, keeping the same semantic grouping.

### 2.3 Bridge Pino to the existing event log

You don’t want to lose the UI‑driven event log. The cleanest way is to keep `logEvent` as the entry point for UI events, but have it delegate to Pino as well.

```ts
// client/backend/eventlog.ts (refactored)
import { sectionLogger } from "../../shared/logger";
import { type LogLevel, type LogEntry } from "../../shared/log_messages";

// … existing imports and constants …

const pinoLoggers: Record<LogLevel, ReturnType<typeof sectionLogger>> = {
    info: sectionLogger("info"),
    warn: sectionLogger("warn"),
    error: sectionLogger("error"),
};

export function logEvent(
    level: LogLevel,
    section: string,
    message: string,
): void {
    // 1️⃣ Send the event to Pino (structured, transports, etc.)
    const pino = pinoLoggers[level].child({ section });
    pino[level]({ msg: message }); // Pino will treat `msg` as the log message

    // 2️⃣ Keep the existing UI event‑log behaviour unchanged
    const at = Date.now();
    // … existing folding / entries / scheduleSave / listeners logic …
}
```

**But** you may want to avoid double‑logging (Pino _and_ the in‑memory array) if the UI log is also meant for external consumption. A more integrated approach is to **use a Pino custom stream** that writes to the `entries` array:

```ts
// shared/logger.ts (extended)
import { Writable } from 'node:stream';
import { LOG_MAX, type LogEntry } from './log_messages';

let nextId = 1;
const uiEntries: LogEntry[] = [];

const uiStream = new Writable({
  write(chunk, _enc, cb) {
    try {
      const log = JSON.parse(chunk.toString());
      const entry: LogEntry = {
        id: nextId++,
        at: Date.parse(log.time) || Date.now(),
        level: log.level as LogLevel,
        section: log.section ?? 'General',
        message: log.msg,
        count: 1,
      };
      // folding logic, cap, persistence, notify listeners …
      cb();
    } catch (e) {
      cb(e as Error);
    }
  },
});

export const logger = pino(
  { level: /* … */ },
  pino.multistream([
    { stream: process.stdout }, // normal Pino output
    { stream: uiStream },      // feeds the UI event log
  ]),
);
```

Then `logEvent` becomes a thin wrapper:

```ts
export function logEvent(level: LogLevel, section: string, message: string) {
    logger[level]({ section, msg: message });
}
```

This way **every Pino log line automatically appears in the event log**, and you can remove the manual `entries.push` logic from `eventlog.ts`. The `uiStream` handles folding repeats, persistence, and listener notification exactly as the old code did.

### 2.4 Replace direct `console.*` calls

Search for `console.warn` and `console.error` and replace them with the appropriate logger:

```ts
// eventlog.ts (old)
console.warn(`Cannot write ${LOG_FILE}: ${errorMessage(err)}`);

// eventlog.ts (new)
import { logger } from "../../shared/logger";
logger.warn({ err, file: LOG_FILE }, "Cannot write log file");
```

```ts
// push.ts (old)
console.error("Status broadcast failed:", errorMessage(err));

// push.ts (new)
import { logger } from "../../shared/logger";
logger.error({ err }, "Status broadcast failed");
```

Passing the raw error object (`err`) lets Pino serialise the stack trace automatically, which is far more useful than a string.

### 2.5 Server‑side logging

The `server/` tree has its own entry points (`server/main.ts`, etc.). Import the same `shared/logger.ts` (or create a server‑specific logger if the server should log to a different file/transport). Because the logger is configured once, you only need to ensure the server process sets the desired `LOG_LEVEL` and `NODE_ENV`.

If the server needs a different transport (e.g., writing to a file instead of stdout), you can create a **server‑specific logger** that shares the base options but overrides the transport:

```ts
// server/logger.ts
import { logger as baseLogger } from "../shared/logger";

export const logger = baseLogger.child({ service: "ctrlirl-server" });
```

### 2.6 Environment configuration

Document the new environment variables in `README.md` or an `.env.example`:

```
LOG_LEVEL=debug          # trace | debug | info | warn | error | fatal
NODE_ENV=development     # enables pino-pretty
```

This gives operators fine‑grained control without rebuilding.

---

## 3. What you gain

| Before                                           | After                                                                                        |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Custom in‑memory log + scattered `console.*`     | One **structured** logger (Pino) used everywhere.                                            |
| No log levels beyond the custom `LogLevel` type. | Full Pino level hierarchy (`trace`→`fatal`) and runtime filtering via `LOG_LEVEL`.           |
| Manual string interpolation in `console` calls.  | Object‑based logging: `logger.info({ userId, action }, 'User logged in')` → searchable JSON. |
| No redaction of secrets.                         | Built‑in `redact` for sensitive fields (socket info, auth headers).                          |
| Different logging in client vs. server.          | Shared configuration; optional child loggers for service/section tags.                       |
| UI event log and system log are separate.        | (Optional) **Unified stream** so every Pino log can feed the UI event log automatically.     |

---

## 4. Migration checklist

-   [ ] Add `pino` and `pino-pretty` to `package.json`.
-   [ ] Create `shared/logger.ts` with level, transport, redaction, and (optionally) the custom UI stream.
-   [ ] Refactor `client/backend/eventlog.ts` to delegate to Pino (either via wrapper or custom stream).
-   [ ] Replace all `console.warn` / `console.error` / `console.log` in `client/backend` and `server/` with `logger.*`.
-   [ ] (Optional) Remove the manual `entries` array management from `eventlog.ts` if you adopt the custom stream approach.
-   [ ] Add `LOG_LEVEL` and `NODE_ENV` to environment documentation.
-   [ ] Run the existing test suite (`bun test`) to ensure the event‑log behaviour (folding, persistence, push notifications) still passes.

---

## 5. Bun‑specific notes

Pino works out of the box with Bun. However, keep these points in mind:

-   **`pino-pretty`** is a development‑only transport. In production, stick to the default JSON output so logs can be shipped to a collector.
-   Bun’s `Bun.file` and `Bun.write` can be used inside the custom stream if you prefer Bun‑native file I/O over Node’s `fs`.
-   If you use the **custom stream** approach, ensure the stream handles back‑pressure; the `Writable` implementation above is minimal—add `highWaterMark` or queueing if you expect bursts of log lines.

---

By following this plan, you replace the ad‑hoc logging with a modern, structured Pino setup while **preserving the existing UI event‑log contract** and keeping both the client and server on the same logging foundation.
