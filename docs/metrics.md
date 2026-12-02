# Prometheus Metrics

Ctrl-IRL exposes Prometheus metrics end-to-end:

```
client modules ──► device registry ──(remote, ws)──► server registry ◄── server HTTP middleware
     (gauge/counter/histogram)    (shared/metrics)     metrics_store      (request duration, sockets)
                                                                        │
                                                           GET /metrics (Bearer <project token>)
                                                                                │
                                                                        Prometheus scrape
```

Everything runs on the built-in Elysia servers; there is no
`prom-client`, no `node-prometheus`, no separate exporter process. The
reporting protocol is a plain JSON frame over the existing remote
transport (`shared/metrics/protocol.ts`), and the text rendering is a
small local renderer (`shared/metrics/render.ts`) that implements the
`text/plain; version=0.0.4` format.

## Endpoints

| Endpoint | Where | Auth |
| --- | --- | --- |
| `GET /metrics` | control server (default port `8090`) | project token (see below) |
| `GET /metrics` | device client (when enabled) | none — local only |

The server endpoint merges **server-native metrics** (request duration,
active WebSocket connections, device reports received) with the latest
**device snapshots** from every device that belongs to the project owned
by the presented token. A device's series is labeled with
`device="<host>:<port>"` (the transport address it connects with) and
`role="<role>"`; the server's own series carry `node="<hostname>"`.

### Authentication and project scoping

`/metrics` authenticates with a **project token**:

```bash
curl -H "Authorization: Bearer <project token>" http://ctrl-irl:8090/metrics
# query-param variant (for prometheus scraping):
curl "http://ctrl-irl:8090/metrics?token=<project token>"
```

The token is resolved through `auth.projectForToken`, which matches
device tokens first and project tokens second, so a device token also
works but is scoped to that device's project. No device is ever
rendered outside the presenting token's project, and a device's
snapshot is discarded by the store if its id does not belong to the
project. `--no-auth` (dev mode) renders the local project.

## Metric catalogue

### Server (control server process)

| Metric | Type | Labels | Description |
| --- | --- | --- | --- |
| `ctrlirl_server_info` | gauge | `node`, `role` | Always 1; identity series |
| `ctrlirl_server_request_duration_seconds` | histogram | `node`, `method`, `route`, `status` | HTTP request duration |
| `ctrlirl_server_ws_connections` | gauge | `node` | Active device WebSocket connections |
| `ctrlirl_server_device_reports_rejected_total` | counter | `node`, `reason` | Dropped device metric reports (`protocol`, `samples`, `devices`) |

### Device (per device, labeled `device`, `role`)

| Metric | Type | Labels | Source |
| --- | --- | --- | --- |
| `ctrlirl_device_info` | gauge | `role`, `version` | Always 1; identity series |
| `ctrlirl_device_uptime_seconds` | gauge | — | `process.uptime()` |
| `ctrlirl_device_cpu_percent` | gauge | — | cgroup v2 `cpu.stat` utilization |
| `ctrlirl_device_memory_rss_bytes` | gauge | — | process RSS |
| `ctrlirl_encoder_streaming` | gauge | — | 1 while a stream is running |
| `ctrlirl_encoder_uplink_bytes_per_second` | gauge | `uplink` | per-uplink SRTLA encode rate |
| `ctrlirl_encoder_uplink_rtt_ms` | gauge | `uplink` | per-uplink RTT |
| `ctrlirl_encoder_uplink_loss_permille` | gauge | `uplink` | per-uplink congestion-control loss |
| `ctrlirl_encoder_uplink_connected` | gauge | `uplink` | SRTLA link connected (1) / down (0) |
| `ctrlirl_network_interface_up` | gauge | `iface` | link up (1) / down (0) |
| `ctrlirl_modems_registered` | gauge | `index` | ModemManager `registered,home` / `registered,roaming` |
| `ctrlirl_modems_signal_quality_percent` | gauge | `index` | normalized modem signal |
| `ctrlirl_obs_streaming` | gauge | — | OBS scene streaming |
| `ctrlirl_ctrlink_relay_relay_bytes_per_second` | gauge | `iface`, `direction` | UDP relay rx/tx rate |
| `ctrlirl_ctrlink_relay_relay_up` | gauge | `iface` | relay socket running |

## Prometheus deployment

Scrape config (Bearer auth, per-device series):

```yaml
scrape_configs:
  - job_name: "ctrlirl-server"
    metrics_path: /metrics
    static_configs:
      - targets: ["ctrl-irl:8090"]
    bearer_token: "<project token>"
```

### Grafana dashboard

An importable dashboard covering the whole catalogue lives at
[`grafana/ctrlirl.json`](grafana/ctrlirl.json). In Grafana: **Dashboards →
New → Import** → paste the file (or upload it) with the Prometheus
datasource selected. It ships with `role` and `device` template variables,
stat tiles for streaming/relay/sockets, per-uplink rates/RTT/loss,
modem/interface state, and the server request-latency percentiles.

Starter alert rules:

```yaml
groups:
  - name: ctrlirl
    rules:
      - alert: CtrIrlEncoderNotStreaming
        expr: ctrlirl_encoder_streaming == 0
        for: 5m
        labels: { severity: warning }
        annotations: { summary: "{{ $labels.device }} is not streaming" }

      - alert: CtrIrlRelayDown
        expr: ctrlirl_ctrlink_relay_relay_up == 0
        for: 2m
        labels: { severity: critical }
        annotations: { summary: "ctrlink relay {{ $labels.iface }} on {{ $labels.device }} is down" }

      - alert: CtrIrlModemLostRegistration
        expr: ctrlirl_modems_registered == 0
        for: 5m
        labels: { severity: warning }
        annotations: { summary: "modem {{ $labels.index }} on {{ $labels.device }} lost registration" }
```

## Configuration

| Variable | Default | Where | Purpose |
| --- | --- | --- | --- |
| `CTRLIRL_METRICS_ENABLED` | `true` | device | Master switch for the device registry + reporter. `false` disables everything (rollback, no code rollback needed). |
| `CTRLIRL_METRICS_INTERVAL_MS` | `30000` | device | Reporter interval; values below the 5 s floor are clamped. |
| `CTRLIRL_METRICS_STALE_MS` | `60000` | server | Snapshot TTL; devices without a fresh report are swept out of `/metrics`. |

## Adding a metric (recipe)

1. Register the metric once from the owning module's `registerMetrics`
   hook (`client/modules/<id>/backend.ts`) — e.g.
   `registry.register({ name: "ctrlirl_foo_gauge", help: "...", type: "gauge" })`.
   The device core calls this at module start and keeps the registry
   alive for the process lifetime: no per-tick register/unregister.
2. Update the handle on data events (`inc`/`set`/`observe`), including
   in the stop path (clear state, e.g. `set(0, ...)`).
3. Done — the device reporter includes the series in every snapshot and
   the server renders them with `device`/`role` labels automatically.
   For server-side metrics register via `server/core/metrics.ts`.

## Limitations

- **Encoder encoder-side counters** (`frames_encoded_total`,
  `encode_duration_seconds`) are not exposed: `ctrlirl-coder` runs as a
  subprocess and reports no per-frame stats over the stats loop that
  Ctrl-IRL sees. The SRTLA uplink rate is the closest proxy today.
- **Modem byte counters** are not exposed: ModemManager exposes no
  reliable per-modem traffic counters on the current targets; the
  relay rates (`ctrlirl_ctrlink_relay_relay_bytes_per_second`) cover
  the actual data path.
- **OBS dropped frames** are not exposed: the OBS WebSocket protocol
  provides `streamOBS` state but no drop counter in the fields
  consumed here.
- Snapshots are **latest-wins** per device (not time series);
  Prometheus does the time-series storage. The device keeps at most
  5000 samples per report (2000 per series).

## Rollback

Set `CTRLIRL_METRICS_ENABLED=false` on devices and restart; the server
keeps serving `/metrics` with server-native metrics only and the 404-ish
empty device section. Server-side there is no switch: the endpoint is
inert without device reports.
