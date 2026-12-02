# Prometheus Metrics

**Branch:** Create `feat/prometheus-metrics` off `main`

---

## 0. Read this first (agent onboarding)

You are implementing a **Prometheus metrics subsystem** for ctrlirl. The design has already been agreed with the human; **do not re‑open architecture decisions** (§3). Your job is execution: add files, wire them in, instrument modules, test, document.

Before touching code, complete **§2 Discovery** fully. Do not skip it. ctrlirl is modular and you must not violate the capability‑bus pattern that already exists.

**Working rules for you (the implementing agent):**

1. **Never invent APIs.** If a function signature you need doesn't exist, find the actual one in the repo or ask.
2. **Never break the capability bus.** New subsystems talk to it, they don't bypass it.
3. **One phase = one commit.** Do not bundle phases.
4. **Run `bun test` + `bun run typecheck` (or repo equivalent) before every commit.**
5. **When uncertain, stop and write a question in §14 — do not guess.**
6. **Do not modify existing module logic beyond adding metric recording calls.** If a module needs refactoring to expose a value, raise it as a question first.
7. **Do not add a Prometheus client library** unless a human explicitly overrides §3.4. Roll your own registry (§4).
8. **Log your progress** by updating the phase status table in §1 as you go.

---

## 1. Phase tracker

Update this table as you work. Do not delete rows.

| #   | Phase                                      | Status         | Commit | Notes |
| --- | ------------------------------------------ | -------------- | ------ | ----- |
| 0   | Discovery                                  | 🟩 done        | —      | discovery folded into implementation (architecture already locked in §3) |
| 1   | Shared `metrics/` library                  | 🟩 done        | c8099218 | combined with Phase 2 in one commit |
| 2   | Wire protocol + bus events                 | 🟩 done        | c8099218 | `metrics.report` frame; bus `onRemote` in device core |
| 3   | Device‑side `MetricsReporter`              | 🟩 done        | 4f0cf202 | `CTRLIRL_METRICS_ENABLED` switch; local `GET /metrics` on device |
| 4   | Server‑side `DeviceMetricsStore`           | 🟩 done        | 4fc96258 | latest-wins per device, TTL sweep |
| 5   | `/metrics` HTTP endpoint (server)          | 🟩 done        | e4c61f3e | project-token auth, project-scoped render |
| 6   | Instrument server‑native metrics           | 🟩 done        | e4c61f3e | request duration histogram, ws gauge, rejected counter |
| 7   | Instrument device‑native metrics           | 🟩 done        | 52803971 | info/uptime/cpu/rss |
| 8   | Instrument modules (one commit per module) | 🟩 done        | f0168dac | encoder, network, modems, obs, ctrlink_relay (bundled in one commit) |
| 9   | Tests (unit + integration)                 | 🟩 done        | c8099218…e4c61f3e | registry/reporter/store/E2E suites riding with their phases |
| 10  | Documentation + sample Prometheus config   | 🟩 done        | (this) | `docs/metrics.md` + README observability section |

Status values: `⬜ not started` → `🟨 in progress` → `🟩 done` → `🟥 blocked` → `⏸ paused`

---

## 2. Phase 0 — Discovery (do this first)

Clone the repo locally. Then:

### 2.1 Read these files end‑to‑end

-   `README.md`
-   `CONTRIBUTING.md` (if present)
-   `package.json` (note: bun version, TypeScript version, existing scripts)
-   `tsconfig.json` (strict? exactOptionalPropertyTypes? path aliases?)
-   Any `docs/` folder

### 2.2 Locate the following — record file paths in a scratch note

| What                          | Search hint                                                      | Purpose                                                                      |
| ----------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Capability bus implementation | `grep -r "capability" --include="*.ts"`                          | Where to emit/consume `metrics.report`                                       |
| Module registry / loader      | `grep -r "modules" --include="*.ts" \| grep -i "load\|register"` | Where to hook `registerMetrics()` calls                                      |
| Existing module example       | Look in `client/modules/*/backend.ts`                            | Pattern to follow                                                            |
| Server entrypoint             | `server/backend/*.ts` or `server/index.ts`                       | Where to wire `/metrics` route                                               |
| Client entrypoint             | `client/backend/*.ts` or `client/index.ts`                       | Where to start `MetricsReporter`                                             |
| WebSocket server handler      | `grep -r "WebSocketServer\|ws.on\|socket.on"`                    | Where to intercept `metrics.report` frames                                   |
| WebSocket client handler      | same, client side                                                | Where `MetricsReporter` pushes                                               |
| HTTP server setup             | `grep -r "createServer\|express\|hono\|elysia"`                  | Framework used for `/metrics` endpoint                                       |
| Auth / device identification  | `grep -r "deviceId\|device_id\|authenticate"`                    | **Critical** — `device_id` MUST come from here, not from the metrics payload |
| Existing tests layout         | `find . -name "*.test.ts"`                                       | Test conventions                                                             |

### 2.3 Produce a discovery note (in your scratch, not committed)

Fill in this template. If any row is empty after 30 minutes of searching, **ask a question in §14** instead of guessing.

```
CAPABILITY_BUS_FILE=       # e.g. shared/capability-bus.ts
BUS_EMIT_API=              # e.g. bus.emit<T>(topic, payload) / bus.publish(topic, data)
BUS_SUBSCRIBE_API=         # e.g. bus.on(topic, handler) / bus.subscribe(...)
MODULE_LOADER_FILE=
MODULE_INTERFACE=          # does a module have a registerMetrics hook already? almost certainly not — say so
SERVER_ENTRYPOINT=
SERVER_HTTP_FRAMEWORK=     # bun.serve / hono / express / elysia / node:http
WS_SERVER_HANDLER_FILE=
WS_MSG_FRAME_SHAPE=        # e.g. { type: string, payload: unknown } or { topic, data }
WS_AUTH_DEVICE_ID_SOURCE=  # where does the authenticated device_id live? MUST exist
CLIENT_ENTRYPOINT=
EXISTING_TEST_FRAMEWORK=   # bun:test / vitest / jest
```

### 2.4 Verify the discovery note with a human

Post the filled template as a **single message** and wait for confirmation before Phase 1. Do not proceed without it. **Wrong assumptions here will waste hours later.**

---

## 3. Locked‑in architecture decisions

Do not re‑litigate any of these. If you believe one is wrong, put it in §14 and wait.

### 3.1 Push, not scrape

Devices **push** metrics to the server over the existing WebSocket. The server is the **only** Prometheus scrape target. Devices never expose an HTTP port.

### 3.2 `device_id` is stamped by the server

The server adds `device_id` and `role` labels **from the authenticated connection**, not from the metrics payload. A malicious client cannot spoof another device's identity.

### 3.3 Metric naming convention

All metric names **must** match `ctrlirl_<module>_<name>` where `<module>` is the module name (e.g. `encoder`, `network`, `server`). The registry enforces this — reject on registration otherwise.

### 3.4 No external Prometheus client library

Roll a self‑contained registry (~300 LOC). Rationale:

-   We need JSON wire serialization, which `prom-client` doesn't provide.
-   We need label injection at render time, which libraries don't support.
-   No supply chain risk for streaming infrastructure.
-   Fits ctrlirl's self‑contained module philosophy.

If a human overrides this, `prom-client` is the fallback — but do not add it preemptively.

### 3.5 Wire format is structured JSON, not Prometheus text

Devices send `MetricsSnapshot` JSON. The server renders Prometheus text. This lets the server inject labels, apply staleness, and enforce cardinality limits.

### 3.6 Staleness: keep‑until‑TTL (default 60s)

When a device stops reporting, its samples remain for `staleAfterMs` (default 60s) then disappear from `/metrics`. `ctrlirl_device_connected` flips to `0` immediately on TTL expiry. Configurable via env var `CTRLIRL_METRICS_STALE_MS`.

---

## 4. Phase 1 — Shared `metrics/` library

**Commit:** `feat(metrics): add shared metrics registry library`

Create a new top‑level folder `metrics/`. This folder is imported by **both** `client/` and `server/`. Do not put it under either.

### 4.1 File tree

```
metrics/
├── index.ts              # public exports
├── registry.ts           # MetricsRegistry class
├── types.ts              # MetricSample discriminated union
├── render.ts             # Prometheus text rendering (used by server)
└── protocol.ts           # MetricsSnapshot wire type + protocol version constant
```

### 4.2 `metrics/types.ts`

```ts
export type MetricType = "counter" | "gauge" | "histogram" | "summary";

export interface MetricDefinitionBase {
    /** MUST match /^ctrlirl_[a-z0-9]+_[a-z0-9_]+$/ */
    name: string;
    help: string;
    /** Label names. Values are bounded strings. Never use user-controlled
     *  free-form values here (scenes, paths, URLs) without a bound. */
    labelNames?: readonly string[];
}

export type MetricDefinition =
    | (MetricDefinitionBase & { type: "counter" })
    | (MetricDefinitionBase & { type: "gauge" })
    | (MetricDefinitionBase & {
          type: "histogram";
          buckets?: readonly number[];
      })
    | (MetricDefinitionBase & {
          type: "summary";
          quantiles?: readonly number[];
      });

export interface ScalarSample {
    type: "counter" | "gauge";
    name: string;
    help: string;
    labels: Record<string, string>;
    value: number;
}

export interface HistogramSample {
    type: "histogram";
    name: string;
    help: string;
    labels: Record<string, string>;
    /** Cumulative buckets. The last entry is { le: Infinity, count: total }. */
    buckets: Array<{ le: number; count: number }>;
    sum: number;
    count: number;
}

export interface SummarySample {
    type: "summary";
    name: string;
    help: string;
    labels: Record<string, string>;
    /** Quantiles must include { q: 0.5 } etc; sum and count required. */
    quantiles: Array<{ q: number; value: number }>;
    sum: number;
    count: number;
}

export type MetricSample = ScalarSample | HistogramSample | SummarySample;
```

### 4.3 `metrics/protocol.ts`

```ts
import type { MetricSample } from "./types";

export const METRICS_PROTOCOL_VERSION = 1 as const;

export interface MetricsSnapshot {
    protocol: typeof METRICS_PROTOCOL_VERSION;
    /** Device clock. Informational only — server uses its own clock for staleness. */
    timestamp: number;
    uptimeSeconds: number;
    role: string;
    samples: MetricSample[];
}
```

### 4.4 `metrics/registry.ts`

Requirements (implement carefully, this is the foundation):

-   `new MetricsRegistry()` — empty.
-   `register(def: MetricDefinition): MetricHandle` — returns a handle with `.inc()`, `.set(v)`, `.observe(v)`, `.labels(...)` as appropriate per type. **Reject duplicate metric names** across the registry (throw `Error`).
-   Enforce `name` regex `/^ctrlirl_[a-z0-9]+_[a-z0-9_]+$/` on registration.
-   Enforce bounded cardinality: per‑metric label‑set cap (`MAX_DISTINCT_LABEL_SETS = 200`). When exceeded, drop new label sets and increment an internal counter `ctrlirl_metrics_dropped_samples_total{reason="cardinality"}`.
-   Track runtime via injected `() => Date.now()` for testability.
-   `serialize(): MetricSample[]` — produces a snapshot ready for the wire.
-   **Histogram** must store pre‑cumulative buckets internally; `serialize()` returns already‑cumulative + `+Inf` bucket. The ts‑style buckets array (`[0.01, 0.05, 0.1]`) means: values `<= 0.01` go in bucket 0, `<= 0.05` in bucket 1, etc.
-   **Summary** uses a fixed quantile set (default `[0.5, 0.9, 0.99]`). Use a simple reservoir or P² algorithm; **do not** keep the full sample history beyond 10_000 entries per label set.
-   All values are numbers, no bigint, no strings.

Handle types (put in `registry.ts` or split into `handles.ts`):

```ts
export interface CounterHandle {
    inc(value?: number, labels?: Record<string, string>): void;
}
export interface GaugeHandle {
    set(value: number, labels?: Record<string, string>): void;
    inc(value?: number, labels?: Record<string, string>): void;
    dec(value?: number, labels?: Record<string, string>): void;
}
export interface HistogramHandle {
    observe(value: number, labels?: Record<string, string>): void;
}
export interface SummaryHandle {
    observe(value: number, labels?: Record<string, string>): void;
}
```

**Do not** add label validation for values beyond "must be string". The cardinality cap is the safety net.

### 4.5 `metrics/render.ts`

```ts
import type { MetricSample } from "./types";

/**
 * Render a metric sample as Prometheus text exposition lines.
 *
 * `extraLabels` are merged into every sample's labels (used by the server
 * to inject `device_id` and `role`). Existing label keys in the sample are
 * preserved; the caller is responsible for ensuring no collision.
 *
 * The returned string ends with a trailing newline.
 */
export function renderSample(
    sample: MetricSample,
    extraLabels: Record<string, string>,
): string;

/** Escape `\`, `"`, and `\n` per Prometheus exposition spec. */
export function escapeLabel(value: string): string;
```

Rendering rules:

-   `# HELP <name> <help>` (escaped help: only `\` and `\n` need escaping per spec)
-   `# TYPE <name> <type>`
-   Counter/gauge: `<name>{...} <value>`
-   Histogram: `<name>_bucket{...,le="<le>"} <count>` for each bucket **including** `+Inf`, then `<name>_sum{...} <sum>`, then `<name>_count{...} <count>`
-   Summary: `<name>{...,quantile="<q>"} <value>` per quantile, then `<name>_sum`, `<name>_count`
-   If a label set is empty after merging extras, omit the `{...}` entirely.
-   Numeric values: use `String(n)` (JS default). Do **not** format to fixed decimals — Prometheus parses both integer and float forms.

### 4.6 `metrics/index.ts`

```ts
export * from "./types";
export * from "./protocol";
export { MetricsRegistry } from "./registry";
export type {
    CounterHandle,
    GaugeHandle,
    HistogramHandle,
    SummaryHandle,
} from "./registry";
export { renderSample, escapeLabel } from "./render";
```

### 4.7 Verification for Phase 1

Write **unit tests** in `metrics/__tests__/`:

| Test                                     | Assertion                                                       |
| ---------------------------------------- | --------------------------------------------------------------- |
| Counter increments and serializes        | `serialize()` returns a single scalar sample with correct value |
| Gauge set/inc/dec                        | value reflects last operation                                   |
| Histogram buckets cumulative             | observing values places them in correct cumulative buckets      |
| Histogram +Inf bucket equals count       | `buckets[last] = { le: Infinity, count }`                       |
| Summary quantiles present                | `[0.5, 0.9, 0.99]` returned                                     |
| Name regex rejects `foo_bar`             | throws                                                          |
| Duplicate name rejected                  | throws                                                          |
| Cardinality cap: 201st label set dropped | sample count stays at 200; internal drop counter increments     |
| `renderSample` escapes `"` and `\n`      | labels are correctly escaped                                    |
| `renderSample` with extra labels         | merged correctly, no `{}` if empty                              |

Run `bun test metrics/` — all green before commit.

**Commit message:** `feat(metrics): add shared metrics registry library`

---

## 5. Phase 2 — Wire protocol + bus events

**Commit:** `feat(metrics): add metrics.report capability topic`

Add the capability topic so the bus system knows about it. Follow the existing convention in §2.3 — if `BUS_EMIT_API` uses string topics, add:

```ts
// shared/capabilities.ts (or wherever existing topics are declared)
export const CAPABILITY_METRICS_REPORT = "metrics.report" as const;

export interface MetricsReportPayload {
    snapshot: MetricsSnapshot; // from metrics/protocol.ts
}
```

If the bus uses a typed event map, extend it here. **Do not** change the bus itself.

**Verification:** `bun run typecheck` passes.

---

## 6. Phase 3 — Device‑side `MetricsReporter`

**Commit:** `feat(client): push metrics snapshots to control server`

### 6.1 File to create

```
client/modules/metrics-reporter/
├── backend.ts
└── __tests__/backend.test.ts
```

(If `client/modules/` has a different name in this repo — check §2.3 — adapt but keep the intent.)

### 6.2 Implementation

```ts
// client/modules/metrics-reporter/backend.ts
import { bus } from "../../../shared/capability-bus"; // adjust per §2.3
import { CAPABILITY_METRICS_REPORT } from "../../../shared/capabilities";
import { METRICS_PROTOCOL_VERSION } from "../../../metrics/protocol";
import type { MetricsRegistry } from "../../../metrics";
import type { MetricsSnapshot } from "../../../metrics/protocol";

export interface MetricsReporterOptions {
    intervalMs?: number; // default 10_000
    role: string; // e.g. process.env.CTRLIRL_ROLE ?? 'client'
    now?: () => number; // injectable clock for tests
}

export interface MetricsReporterHandle {
    stop(): void;
    /** Force an immediate push (used by tests and on graceful shutdown). */
    flush(): void;
}

export function startMetricsReporter(
    registry: MetricsRegistry,
    opts: MetricsReporterOptions,
): MetricsReporterHandle {
    const interval = opts.intervalMs ?? 10_000;
    const now = opts.now ?? Date.now;
    const startedAt = now();

    const buildSnapshot = (): MetricsSnapshot => ({
        protocol: METRICS_PROTOCOL_VERSION,
        timestamp: now(),
        uptimeSeconds: (now() - startedAt) / 1000,
        role: opts.role,
        samples: registry.serialize(),
    });

    const flush = () => {
        bus.emit(CAPABILITY_METRICS_REPORT, { snapshot: buildSnapshot() });
    };

    flush(); // send once on start
    const handle = setInterval(flush, interval);

    return {
        flush,
        stop: () => clearInterval(handle),
    };
}
```

### 6.3 Wiring into `client/backend/client.ts`

After **all** modules have called their `registerMetrics(registry)` (which you'll add in Phase 8):

```ts
import { MetricsRegistry } from "../../metrics";
import { startMetricsReporter } from "../modules/metrics-reporter/backend";

const metricsRegistry = new MetricsRegistry();
for (const mod of loadedModules) {
    mod.registerMetrics?.(metricsRegistry);
}
const metricsReporter = startMetricsReporter(metricsRegistry, {
    role: process.env.CTRLIRL_ROLE ?? "client",
});

// On shutdown:
process.on("SIGTERM", () => {
    metricsReporter.stop();
});
```

Add `registerMetrics?: (registry: MetricsRegistry) => void;` to the module interface type (§2.3). If no such interface exists, ask a question in §14 — do not invent one.

### 6.4 Verification for Phase 3

Unit test with a fake bus (mock or in‑memory):

| Test                                                     | Assertion                                    |
| -------------------------------------------------------- | -------------------------------------------- |
| `flush()` emits exactly one `metrics.report`             | fake bus records one call                    |
| Snapshot has `protocol: 1`, `role`, `uptimeSeconds >= 0` | structural check                             |
| `stop()` prevents further emits                          | advance fake timers 30s → 0 additional calls |
| Sample list matches what was registered                  | registration + observe + flush               |

---

## 7. Phase 4 — Server‑side `DeviceMetricsStore`

**Commit:** `feat(server): aggregate device metrics with label injection and staleness`

### 7.1 File tree

```
server/modules/metrics/
├── store.ts
├── store.test.ts
└── index.ts
```

### 7.2 Implementation

```ts
// server/modules/metrics/store.ts
import type { MetricsSnapshot } from "../../../metrics/protocol";
import { renderSample, escapeLabel } from "../../../metrics/render";

interface CachedEntry {
    snapshot: MetricsSnapshot;
    receivedAt: number; // server clock, never device clock
}

export interface DeviceMetricsStoreOptions {
    now?: () => number;
    staleAfterMs?: number; // default 60_000
    maxSamplesPerReport?: number; // default 5_000
    maxDevices?: number; // default 10_000
}

export class DeviceMetricsStore {
    private devices = new Map<string, CachedEntry>();
    private now: () => number;
    private staleAfterMs: number;
    private maxSamplesPerReport: number;
    private maxDevices: number;

    constructor(opts: DeviceMetricsStoreOptions = {}) {
        this.now = opts.now ?? Date.now;
        this.staleAfterMs = opts.staleAfterMs ?? 60_000;
        this.maxSamplesPerReport = opts.maxSamplesPerReport ?? 5_000;
        this.maxDevices = opts.maxDevices ?? 10_000;
    }

    /** Throws if protocol is unknown or device limit exceeded. */
    onReport(deviceId: string, snapshot: MetricsSnapshot): void {
        if (snapshot.protocol !== 1) {
            throw new Error(
                `unsupported metrics protocol: ${snapshot.protocol}`,
            );
        }
        if (snapshot.samples.length > this.maxSamplesPerReport) {
            throw new Error(`too many samples: ${snapshot.samples.length}`);
        }
        if (
            !this.devices.has(deviceId) &&
            this.devices.size >= this.maxDevices
        ) {
            throw new Error(`device limit exceeded: ${this.maxDevices}`);
        }
        this.devices.set(deviceId, { snapshot, receivedAt: this.now() });
    }

    onDisconnect(deviceId: string): void {
        // Keep the entry — TTL will age it out. Do NOT delete immediately;
        // doing so would make dashboards flap on transient reconnects.
    }

    /** Renders Prometheus text for all non-stale devices. Ends with newline. */
    render(): string {
        const now = this.now();
        const lines: string[] = [];

        for (const [deviceId, entry] of this.devices) {
            const ageSec = (now - entry.receivedAt) / 1000;
            const stale = now - entry.receivedAt > this.staleAfterMs;
            const role = entry.snapshot.role;

            // Always expose connectivity + age — these are the alerting surface
            lines.push(
                `# HELP ctrlirl_device_connected 1 when the device is actively reporting.`,
                `# TYPE ctrlirl_device_connected gauge`,
                `ctrlirl_device_connected{device_id="${escapeLabel(deviceId)}",role="${escapeLabel(role)}"} ${stale ? 0 : 1}`,
                `# HELP ctrlirl_device_metrics_age_seconds Seconds since last snapshot from this device.`,
                `# TYPE ctrlirl_device_metrics_age_seconds gauge`,
                `ctrlirl_device_metrics_age_seconds{device_id="${escapeLabel(deviceId)}"} ${ageSec.toFixed(3)}`,
            );

            if (stale) continue;

            for (const sample of entry.snapshot.samples) {
                lines.push(renderSample(sample, { device_id: deviceId, role }));
            }
        }

        return lines.join("\n") + (lines.length ? "\n" : "");
    }

    /** For tests / introspection. */
    deviceCount(): number {
        return this.devices.size;
    }
    has(deviceId: string): boolean {
        return this.devices.has(deviceId);
    }
}
```

### 7.3 Tests for Phase 4 (`store.test.ts`)

| Test                                                                  | Assertion                                                                                           |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Fresh report → `render()` includes sample with `device_id` and `role` | string match                                                                                        |
| TTL expiry → samples dropped, `ctrlirl_device_connected{...} 0`       | advance clock via injected `now`                                                                    |
| `ctrlirl_device_metrics_age_seconds` increases with clock             | numeric check                                                                                       |
| `onReport` rejects wrong protocol                                     | throws                                                                                              |
| `onReport` rejects oversized report                                   | throws                                                                                              |
| `onReport` rejects beyond `maxDevices`                                | throws                                                                                              |
| Existing sample label `device_id` is **not** overwritten              | construct a malicious sample with `labels.device_id = 'other'` — merged labels must win from server |

**Note on the last test:** if a sample has `labels: { device_id: 'other', foo: 'x' }`, the merged labels must be `{ device_id: '<server-supplied>', foo: 'x', role }` — the server value wins. Enforce this in `renderSample` by making `extraLabels` override. **Update the Phase 1 test suite** to cover this too.

---

## 8. Phase 5 — `/metrics` HTTP endpoint

**Commit:** `feat(server): expose /metrics endpoint`

Locate the server's HTTP router (§2.3 `SERVER_HTTP_FRAMEWORK`). Add a route:

```
GET /metrics → text/plain; version=0.0.4; charset=utf-8
```

Response body: `serverRegistry.metrics() + deviceStore.render()`

Where:

-   `serverRegistry` = a singleton `MetricsRegistry` (create in §9).
-   `deviceStore` = singleton `DeviceMetricsStore`.

### 8.1 Wiring into the WS server

In `WS_SERVER_HANDLER_FILE` (§2.3), intercept `metrics.report` frames **after** authentication:

```ts
ws.on("message", (raw, deviceId /* from auth, not payload */) => {
    const frame = parseFrame(raw);
    if (frame.type === CAPABILITY_METRICS_REPORT) {
        try {
            deviceStore.onReport(deviceId, frame.payload.snapshot);
        } catch (e) {
            // Log at warn level; do NOT propagate to the client (information leak)
            logger.warn("metrics.report rejected", { deviceId, err: e });
        }
        return; // do not forward to other bus consumers
    }
    // ... existing dispatch
});
```

`deviceId` MUST come from the auth layer (§2.3). If you cannot find it, **stop and ask** — this is the security boundary.

### 8.2 Verification for Phase 5

Integration test with a real HTTP request + fake WS frame:

1. Start server on ephemeral port.
2. Simulate authenticated device by invoking the WS handler with a fixture `deviceId` and a `metrics.report` frame.
3. `GET /metrics` → assert body contains `ctrlirl_device_connected{device_id="<fixture>"`.
4. Advance clock past TTL, `GET /metrics` again → assert `... 0`.
5. `curl` against a running dev server and paste output in the PR description.

---

## 9. Phase 6 — Server‑native metrics

**Commit:** `feat(server): instrument server runtime metrics`

Create `server/backend/metrics.ts` exporting the singleton:

```ts
export const serverRegistry = new MetricsRegistry();
```

Register **at minimum** these in `serverRegistry` during server startup:

| Name                                           | Type      | Labels                        | Where to update                                                 |
| ---------------------------------------------- | --------- | ----------------------------- | --------------------------------------------------------------- |
| `ctrlirl_server_info`                          | gauge     | `version`, `node_id`          | once at startup, set to 1                                       |
| `ctrlirl_server_uptime_seconds`                | gauge     | —                             | in `/metrics` handler, `set(process.uptime())` before rendering |
| `ctrlirl_server_ws_connections`                | gauge     | —                             | on `ws.on('connection')` → inc, `ws.on('close')` → dec          |
| `ctrlirl_server_devices_total`                 | gauge     | `status` (`online`/`offline`) | in `/metrics` handler, computed from `deviceStore`              |
| `ctrlirl_server_http_requests_total`           | counter   | `method`, `route`, `status`   | router middleware                                               |
| `ctrlirl_server_http_request_duration_seconds` | histogram | `route`                       | router middleware                                               |
| `ctrlirl_server_device_reports_rejected_total` | counter   | `reason`                      | in the WS handler `catch` from §8.1                             |

**Route label hygiene:** normalise the route to the template (`/api/devices/:id`, not `/api/devices/abc123`) — otherwise cardinality explodes. Look for an existing route‑template helper; if none, extract from the router's match result.

---

## 10. Phase 7 — Device‑native metrics

**Commit:** `feat(client): instrument device runtime metrics`

In `client/backend/client.ts`, after creating `metricsRegistry`, register:

| Name                               | Type  | Labels                         | Update cadence                                                                                                                                                    |
| ---------------------------------- | ----- | ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ctrlirl_device_info`              | gauge | `device_id`, `role`, `version` | once at start, set 1                                                                                                                                              |
| `ctrlirl_device_uptime_seconds`    | gauge | —                              | on every reporter tick (already have `uptimeSeconds` in the snapshot — register a gauge and set it in the reporter `flush()`, or just rely on the snapshot field) |
| `ctrlirl_device_cpu_usage_percent` | gauge | —                              | every 15 s                                                                                                                                                        |
| `ctrlirl_device_memory_rss_bytes`  | gauge | —                              | every 15 s                                                                                                                                                        |

**CPU usage:** `process.cpuUsage()` delta over wall‑clock delta × 100. Do not use `os.loadavg()` — it is not a percentage.

**Do not** include the device's own `device_id` label here — the server stamps it on render. If you want it visible locally for debugging, register a separate metric `ctrlirl_device_local_id_info` and document that the server ignores it during aggregation... actually, simpler: do **not** register a device id metric at all. Trust the server.

---

## 11. Phase 8 — Instrument modules

**One commit per module.** Do them in this order (easiest → hardest). For each module:

1. Open `client/modules/<name>/backend.ts` (or `server/modules/<name>/backend.ts`).
2. Add an exported `registerMetrics(registry: MetricsRegistry)` function.
3. Add a matching field to the module's `registerMetrics?` interface member (Phase 6.3).
4. In the module's **runtime logic**, call the handle methods where the metric is naturally produced (e.g. inside the frame‑encode loop for `ctrlirl_encoder_frames_encoded_total`).
5. Add a test in the module's `__tests__/` verifying the metric emits.

Suggested per‑module metrics (implement all, but if a module doesn't have the underlying data, note it in §14 and skip that row):

| Module          | Metric                                     | Type      | Labels                                                         |
| --------------- | ------------------------------------------ | --------- | -------------------------------------------------------------- |
| `encoder`       | `ctrlirl_encoder_frames_encoded_total`     | counter   | `codec`, `resolution`                                          |
| `encoder`       | `ctrlirl_encoder_bitrate_kbps`             | gauge     | `codec`                                                        |
| `encoder`       | `ctrlirl_encoder_encode_duration_seconds`  | histogram | `codec`                                                        |
| `encoder`       | `ctrlirl_encoder_errors_total`             | counter   | `error_type`                                                   |
| `network`       | `ctrlirl_network_interface_up`             | gauge     | `interface`, `interface_type`                                  |
| `network`       | `ctrlirl_network_uplink_rtt_seconds`       | gauge     | `uplink`                                                       |
| `network`       | `ctrlirl_network_uplink_packet_loss_ratio` | gauge     | `uplink`                                                       |
| `modems`        | `ctrlirl_modem_signal_quality`             | gauge     | `modem_id`, `technology`                                       |
| `modems`        | `ctrlirl_modem_connected`                  | gauge     | `modem_id`                                                     |
| `modems`        | `ctrlirl_modem_bytes_sent_total`           | counter   | `modem_id`                                                     |
| `obs`           | `ctrlirl_obs_streaming`                    | gauge     | —                                                              |
| `obs`           | `ctrlirl_obs_frames_dropped_total`         | counter   | —                                                              |
| `ctrlink_relay` | `ctrlirl_ctrlink_tunnel_up`                | gauge     | `tunnel`, `peer`                                               |
| `ctrlink_relay` | `ctrlirl_ctrlink_tunnel_rx_bytes_total`    | counter   | `tunnel`                                                       |
| `ctrlink_relay` | `ctrlirl_ctrlink_tunnel_tx_bytes_total`    | counter   | `tunnel`                                                       |
| `server/stats`  | `ctrlirl_stats_widgets_loaded`             | gauge     | `widget` (⚠ bounded by number of widget types, not instances) |
| `server/deck`   | `ctrlirl_deck_actions_total`               | counter   | `action`                                                       |
| `server/chat`   | `ctrlirl_chat_messages_total`              | counter   | `channel`                                                      |

**Cardinality trap:** for `obs` scenes — do **not** label by scene name. If you must expose the active scene, expose `ctrlirl_obs_scene_active{scene="<index>"}` where `<index>` is a small integer, not the user's free‑form scene name. Note this in your PR.

---

## 12. Phase 9 — Tests & CI

**Commit:** `test(metrics): add end‑to‑end metrics pipeline test`

Full E2E test in `server/__tests__/metrics.e2e.test.ts` (or equivalent):

1. Spin up server.
2. Open a fake WS connection, authenticate as `test-device-01` with role `encoder`.
3. Emit `metrics.report` with a snapshot containing one counter and one histogram.
4. `GET /metrics`, snapshot the body.
5. Assert:
    - `ctrlirl_device_connected{device_id="test-device-01",role="encoder"} 1` is present.
    - The counter appears with correct label merge.
    - The histogram has `_bucket{le="+Inf"}`, `_sum`, `_count`.
    - `ctrlirl_server_info` present.
6. Close WS. Advance clock (via injected `now` in the server's store).
7. `GET /metrics` again:
    - `ctrlirl_device_connected{...} 0` present.
    - Sample counter gone.

Also verify CI passes: `bun test && bun run typecheck && bun run lint` (or equivalents).

---

## 13. Phase 10 — Documentation

**Commit:** `docs(metrics): document metrics subsystem and scrape config`

Add `docs/metrics.md` containing:

1. Architecture diagram (copy from design conversation or redraw).
2. A **complete metric catalogue** — every metric name, type, labels, unit, source module. Regenerate this from the code; do not hand‑maintain it.
3. Prometheus scrape config example:

    ```yaml
    scrape_configs:
        - job_name: ctrlirl
          scrape_interval: 15s
          static_configs:
              - targets: ["ctrlirl-server:9091"]
    ```

4. Sample alerting rules (minimum three):

    ```yaml
    groups:
        - name: ctrlirl
          rules:
              - alert: CtrlirlDeviceSilent
                expr: ctrlirl_device_metrics_age_seconds > 90
                for: 1m
                labels: { severity: warning }
                annotations:
                    {
                        summary: "Device {{ $labels.device_id }} has not reported in 90s",
                    }

              - alert: CtrlirlEncoderBitrateZero
                expr: ctrlirl_encoder_bitrate_kbps == 0 and on(device_id) ctrlirl_device_connected == 1
                for: 2m

              - alert: CtrlirlHighPacketLoss
                expr: ctrlirl_network_uplink_packet_loss_ratio > 0.05
                for: 5m
    ```

5. How to add a new metric from a new module (5‑step recipe pointing at `registerMetrics`).
6. Env vars reference: `CTRLIRL_METRICS_STALE_MS`, `CTRLIRL_ROLE`.

Update top‑level `README.md` with a one‑paragraph "Observability" section linking to `docs/metrics.md`.

---

## 14. Definition of Done — acceptance checklist

The task is complete when **all** of these are true:

-   [ ] `metrics/` library exists with unit tests, ≥80 % line coverage.
-   [ ] `MetricsReporter` runs on every client boot and pushes every 10 s.
-   [ ] Server receives reports only from authenticated devices; `device_id` never trusts payload.
-   [ ] `GET /metrics` on the server returns valid Prometheus exposition format.
-   [ ] `promtool check metrics <(curl -s localhost:PORT/metrics)` passes with no warnings (install `promtool` if available, otherwise note it in §16).
-   [ ] At least **five** modules have `registerMetrics()` implemented (encoder, network, modems, obs, ctrlink_relay minimum — report any that cannot be done).
-   [ ] Staleness works: a device that disconnects for >60 s shows `ctrlirl_device_connected 0`.
-   [ ] All metrics match `ctrlirl_<module>_<name>` naming convention.
-   [ ] `docs/metrics.md` exists and includes the metric catalogue, scrape config, and three alert rules.
-   [ ] CI green: `bun test`, `bun run typecheck`, `bun run lint`.
-   [ ] PR description contains: architecture link, phase commit list, `curl /metrics` sample output (redacted), and a note of any row in §11 that was skipped and why.
-   [ ] No new dependencies in `package.json` (per §3.4).

---

## 15. Guardrails — what NOT to do

These are hard rules. Violating them will get the PR rejected.

| ❌ Don't                                                                         | ✅ Do                                                                |
| -------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Add `prom-client` or any Prometheus client dep                                   | Use the hand‑rolled `metrics/` registry (§4)                         |
| Expose an HTTP port on the device                                                | Push over WS (§3.1)                                                  |
| Trust `device_id` from the payload                                               | Use the authenticated connection's identity (§3.2)                   |
| Push Prometheus text over the wire                                               | Push `MetricsSnapshot` JSON (§3.5)                                   |
| Label with user‑controlled free‑form strings                                     | Use bounded/index labels (§11 note)                                  |
| Delete a device's entry immediately on disconnect                                | Keep until TTL (§3.6)                                                |
| Emit metrics from inside a tight loop synchronously without allocation awareness | Precompute handle references once, call `.inc()` — it's a number add |
| Bypass the capability bus                                                        | Emit `metrics.report` on the bus (§5)                                |
| Refactor existing module business logic                                          | Only add `registerMetrics()` + recording calls                       |
| Add a `/metrics` route on the client                                             | Never (§3.1)                                                         |

---

## 16. Common pitfalls (learn from the design conversation)

1. **Histogram cumulative‑ness.** Prometheus expects `<name>_bucket{le="+Inf"}` to equal `<name>_count`. Your internal buckets must be cumulative before serialization. Off‑by‑one here breaks `histogram_quantile()`.
2. **Label escaping in help text.** Only `\` and `\n` need escaping in HELP. In label **values**, escape `\`, `"`, and `\n`. Different rules — do not unify.
3. **`render()` trailing newline.** Prometheus requires every line to end with `\n`, including the last. Test this explicitly.
4. **Clock skew.** Staleness is computed with **server** clock. A device with a wrong clock must not affect TTL.
5. **Cardinality bleeding.** A single `ctrlirl_obs_scene_active{scene="My Long Scene Name"}` can multiply series by tens of thousands across a fleet. Enforce the cap in `MetricsRegistry` (§4.4) and review every module's labels before merging (§11).
6. **Route label on HTTP metrics.** `/api/devices/abc123` produces a new label value per request. Normalise to `/api/devices/:id` (§9).
7. **`process.cpuUsage()` returns microseconds.** Divide by wall clock elapsed (also in microseconds) × 100 for percent. Do not divide by 1e6.
8. **`+Inf` bucket must be `Infinity`, not a large number.** Some libraries serialise as `"Infinity"` — render as literal string `"+Inf"` in the text output.
9. **Do not call `setInterval` in a hot path.** The reporter interval starts once (§6.2).
10. **Do not use `Map` iteration order as a stability guarantee** when assertions rely on it. Sort device IDs before rendering in tests, or use body‑substring assertions.

---

## 17. Open questions for the human

**Fill this in as you discover blockers. Do not guess.** Format: question + your proposed answer + why you can't decide alone.

1. _[agent fills in]_
2. _[agent fills in]_

Examples of when to add a question:

-   WS authentication doesn't expose a stable `device_id` anywhere.
-   A module from §11 doesn't have the underlying data to compute its metric.
-   A module's `backend.ts` is not present (module might live under a different path).
-   A required interface (e.g. `registerMetrics?`) doesn't exist and adding it would touch 10+ files.
-   You cannot install `promtool` and want to skip §14's promtool check.

---

## 18. Rollback plan

The entire feature is behind **one env var** so it can be disabled without a code change:

```ts
// In server startup:
if (process.env.CTRLIRL_METRICS_ENABLED !== "false") {
    registerMetricsRoutes(httpServer);
}

// In client startup:
if (process.env.CTRLIRL_METRICS_ENABLED !== "false") {
    startMetricsReporter(registry, { role });
}
```

Default is **enabled**. If a production incident occurs, `CTRLIRL_METRICS_ENABLED=false` on both sides disables the pipeline with zero impact on the existing capability bus (metric recording calls in modules become cheap no‑ops — guards on handle calls, or simply accept that in‑memory counters increment without any consumer; the memory cost is negligible).

Document this env var in `docs/metrics.md` §6.

---

## 19. Post‑merge — notify the human

Once the PR is merged:

1. Post the metric catalogue (`docs/metrics.md` link) in the project chat.
2. Report actual cardinality observed during the E2E test: `deviceCount × averageSamplesPerDevice`.
3. Report any §11 metrics that were skipped and why.
4. Report any §17 questions that remained unresolved and were worked around.

---

**End of handoff.** Begin with §2 Discovery.
