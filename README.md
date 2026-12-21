# Ctrl-IRL

![ctrlirl](docs/img/hero.svg)

<div style="float: left; margin-right: 20px;">
<img src="logo-ctrlirl.png" alt="Ctrl-IRL" width="240" />
</div>

Bun-based controller for streaming. One module-driven device client runs the selected role, and an optional control server manages a fleet from a browser.
Every capability is a **self-contained module** that talks to the rest of the system only over a **capability bus**. A device client runs exactly one **role** (a declarative set of modules and capabilities), while an optional **control server** manages a fleet from the browser. The same module system powers both sides: device modules run on the box, server modules power dashboards and overlays.

[![Build & Release](https://img.shields.io/github/actions/workflow/status/majklovec/ctrlirl/release.yml?style=flat-square&label=release)](https://github.com/majklovec/ctrlirl/actions)
[![Version](https://img.shields.io/github/v/tag/majklovec/ctrlirl?style=flat-square&label=version)](https://github.com/majklovec/ctrlirl/releases)
[![Bun](https://img.shields.io/badge/Bun-1.x-f9f1e1?style=flat-square&logo=bun)](https://bun.sh)
[![TypeScript](https://img.shields.io/badge/TypeScript-7.x-3178c6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org)
<br clear="all"/>

## Architecture at a glance

![Architecture](docs/img/architecture.svg)

- **Device client** (`client/`) — runs on the streaming box. Picks a role and starts the modules that role declares.
- **Control server** (`server/`) — optional. Aggregates telemetry from devices, serves the dashboard, and exposes overlays for OBS.
- **Modules** — the unit of functionality. Each module is a directory with a backend (Bun, no DOM) and an optional frontend (device-page card, dashboard widget, overlay element).
- **Capability bus** — the only way modules talk to each other. Modules **provide** named capabilities and **consume** them by name; the core routes requests and events without knowing what they mean.
- **Roles** — declarative sets of modules. A role contains no logic itself; it just names which modules to start.

## Roles

![Roles](docs/img/roles.svg)

A role is a directory under `client/roles/<role>/` with a `role.json` that lists the modules to load. The device client runs exactly one role at a time, chosen with `--role`.

| Role                | What it does                                                              | Key modules                                                 | Capabilities it provides / consumes                                                           |
| ------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `encoder` (default) | Runs ctrlirl-coder with its built-in SRTLA sender                         | `encoder`, `network`, `srtla`, `modems`, `ctrlink_streamer` | provides `network.uplinks`, `network.ctrlink`; consumes `network.interfaces`, `modems.source` |
| `obs`               | Connects to OBS Studio and exposes a scene switcher                       | `obs`                                                       | provides `streamdeck.events`                                                                  |
| `broadcaster`       | SRTLA ingress + RTMP output via ffmpeg                                    | `broadcaster`                                               | provides `streamdeck.events`                                                                  |
| `ctrlink_relay`     | Extends the relay's LAN uplinks to the encoder over plain-UDP↔TUN tunnels | `ctrlink_relay`, `network`, `modems`                        | provides `network.ctrlink` (per-uplink tunnel offers)                                         |

<!-- IMAGE: device dashboard / role picker — e.g. ![Roles](docs/img/roles.png) -->

Capability names in the last column are illustrative. The source of truth is the registration in each module's `backend.ts`.

## Modules

Modules are the unit of functionality. Each lives in its own directory and exposes:

- `backend.ts` — Bun-side code (no DOM). Registers capabilities, event handlers, and lifecycle hooks.
- `frontend.tsx` — optional. Device-page card, dashboard widget, or overlay element.
- `setup.tsx` — optional. Device setup steps, loaded independently of live cards.
- module-local types, styles, and i18n.

A module **never names a role**. It only knows the capabilities it provides and the capabilities it consumes. The role wires them together.

### Device modules

These run on the box, under `client/modules/`.

| Module             | Description                                                                                                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `encoder`          | Starts and supervises `ctrlirl-coder` with selectable native SRT or bonded SRTLA output. Pipeline discovery, automatic restart, live bitrate.                                                                      |
| `network`          | Interface discovery, bond selection and the live `ip monitor`. Provides `network.interfaces` (detection + the bond + reconcile hooks).                                                                             |
| `srtla`            | The SRTLA leg's source routing (per-uplink `ip rule`/`ip route` tables), the SRTLA uplinks file and the default-route failover. Encoder-only. Provides `network.uplinks`.                                          |
| `modems`           | ModemManager (`mmcli`) integration — modem state, enable/disable/reset/connect actions, RAT band selection, autodial and a dual-stack UDP keepalive that holds the cellular bearer open. Provides `modems.source`. |
| `obs`              | Native obs-websocket v5 connection; forwards events into the device event stream.                                                                                                                                  |
| `broadcaster`      | SRTLA ingress + RTMP publishing via ffmpeg.                                                                                                                                                                        |
| `ssh`              | sshd management and SSH account password handling.                                                                                                                                                                 |
| `ctrlink_relay`    | Creates one plain-UDP↔TUN leg per uplink on the relay box (leg TUN `rtltun_<if>`, see **Ctrlink** below).                                                                                                          |
| `ctrlink_streamer` | Creates the matching `rltun<R>_<if>` TUN virtual interfaces on the encoder and registers their IPs as SRTLA uplinks, so each relay uplink provides full Internet egress.                                           |
| `led`              | Drives the Pi board LEDs (blue / green) through their sysfs triggers; named states let other modules mark their phase. Provides `led.control`.                                                                     |
| `speedtest`        | Runs `librespeed-cli` against a LibreSpeed server and streams live NDJSON progress to the device card.                                                                                                             |
| `streamdeck`       | Reads Elgato Stream Deck presses over USB HID; pushes `streamdeck.press` / `.release` events and provides `streamdeck.events`.                                                                                     |
| `systeminfo`       | Board-agnostic hardware telemetry (CPU, disk, network, temperatures) from an auto-detected provider.                                                                                                               |
| `software_update`  | apt-based system updates with streaming `dist-upgrade` progress and reboot detection; opt-in per role (`optional-off`).                                                                                            |
| `uvc`              | Reads/writes UVC standard controls (brightness, contrast, gain, exposure, focus, zoom) of USB webcams. Provides `uvc.devices`.                                                                                     |
| `wifi`             | WiFi uplink through NetworkManager (`nmcli`) — scan, connect/disconnect, persist the network parameters.                                                                                                           |

### Server modules

These run inside the control server / dashboard, under `server/pages/<slice>/modules/` (or as an overlay element with its own backend), and are loaded only when their slice is active.

| Module             | Description                                                                                                                                                                                                      |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stats`            | Per-platform channel stat widgets (YouTube, Twitch, Kick) with live charts; channels come from the project's global channel definitions.                                                                         |
| `chat`             | The server-side chat hub — one provider per platform channel shared by all chat widgets, feeding the dashboard and the OBS overlay element; channels are defined globally per project; TTS reads messages aloud. |
| `deck`             | Fleet dashboard widget ("Buttons") — a virtual StreamDeck across devices; a button fires another module's method on the device it names.                                                                         |
| `overlay_elements` | Built-in OBS overlay elements (frontend plugins) plus the scene-token WebSocket route for the chat feed.                                                                                                         |
| `webrtc`           | A standalone WebRTC overlay element: publishes a phone camera/screen feed to the overlay via its own signaling backend.                                                                                          |

### Capability bus

![Capability bus](docs/img/capability-bus.svg)

Modules communicate **only over the capability bus** — never by direct import.

- A **capability** is a named contract (e.g. `network.uplinks`, `modems.source`, `stream.encoder`).
- A module **provides** a capability by registering it in its backend registration.
- Another module **consumes** it by asking the bus for that name.
- The core knows nothing about individual capabilities — it only routes requests and events by name.

This is what makes modules replaceable and roles declarative: swapping an implementation is a matter of providing the same capability name under a different module.

## Projects — global channel definitions

Projects are the shared containers that dashboards, devices, and overlays scope onto. Each project holds a **global channel list** (up to 16 platform+channel pairs across YouTube, Twitch, TikTok and Kick) that every channel widget and overlay chat element draws from — no per-widget or per-element channel configuration needed.

- **Dashboard channel widgets** (chat, chatters, lastchatters, stats) automatically display data for all channels defined in the project; the stats widget skips platforms it does not cover (TikTok). The **preview** widget is the exception — it embeds one chosen project channel's platform player (video only, no chat), picked in the widget's settings.
- Dashboard pages request the project's channels and cached widget data together at startup, without waiting for the WebSocket. Live updates still come over the WebSocket.
- **Overlay chat elements** (chat, featured) stream from the project's channels — defined once, used everywhere.
- The list is edited on the project's page (`/projects/<id>/`) through the channels API (`GET` / `PATCH /api/projects/:id/channels`; owner/editor may write) and exposed to the other pages through a `projectChannels` capability; changes propagate live to open dashboards and overlays.
- Stored per-widget channel fields from older versions are kept but ignored — existing dashboards switch over to the project's channels on upgrade.
- A project may have multiple dashboards and overlays; all of them share the same channel definitions.

## Ctrlink — uplink transport

![Ctrlink](docs/img/ctrlink.svg)

Ctrlink extends the CtrLink box's LAN uplinks to the encoder so the encoder can reach the Internet (or other destinations) through them. It is a **plain-UDP↔TUN** transport and consists of two cooperating modules:

- **`ctrlink_relay`** (on the CtrLink box) — creates one leg TUN `rtltun_<uplink>` per uplink, each paired with a UDP socket, an egress policy route and NAT.
- **`ctrlink_streamer`** (on the encoder) — creates the matching `rltun<R>_<if>` TUN virtual interfaces. Each becomes a routable uplink the encoder can use for full Internet egress through that relay uplink.

Because this is L3 (routed, not bridged), each leg gets its own per-slot addressing and the encoder routes traffic per uplink, so a vif is a first-class uplink for SRTLA as well. This is useful when the encoder needs a reliable Internet (or site) path through the CtrLink box's uplinks — for example as a cellular fallback.

The tunnels are negotiated over the same control channel that carries SRTLA discovery, so no additional ports need to be opened between the two boxes beyond what SRTLA already uses.

## Requirements

- [Bun](https://bun.sh) — runtime for both the device client and the control server
- Linux with `iproute2` and `iptables`/`nftables` for bonding and policy routing
- `ModemManager` (`mmcli`) for the `modems` module
- [ctrlirl-coder](https://github.com/majklovec/ctrlirl-coder) (encoder, with its built-in SRTLA sender) and `srtla_rec` (broadcaster)
- `ffmpeg` for the `broadcaster` module
- `sshd` for the `ssh` module
- `librespeed-cli` for the `speedtest` module (auto-downloaded from GitHub releases when missing)
- `nmcli` (NetworkManager) for the `wifi` module
- The native `usb` addon (and libusb) for the `uvc` module

Modules check for their own dependencies at startup and log what is missing.

## Getting started

### Install via apt (Linux)

The device client is published as the `ctrlirl` deb package from the project's [signed apt repository](https://majklovec.github.io/ctrlirl/). Add the repo and install:

```sh
sudo mkdir -p /etc/apt/keyrings
curl -fsSL https://majklovec.github.io/ctrlirl/deb/ctrlirl.asc -o /etc/apt/keyrings/ctrlirl.asc
echo "deb [signed-by=/etc/apt/keyrings/ctrlirl.asc] https://majklovec.github.io/ctrlirl/deb ctrlirl main" | sudo tee /etc/apt/sources.list.d/ctrlirl.list
sudo apt-get update
sudo apt-get install ctrlirl
```

The package installs the client to `/opt/ctrlirl`; run a role with `/opt/ctrlirl/ctrlirl --host 0.0.0.0 <role>`.

### Device client

On Debian/Ubuntu, install the encoder's dependencies with:

```sh
sudo bun client/backend/client.ts --role encoder install --install-deps
```

The installer fetches the latest upstream `ctrlirl-coder` package. It must
support `--av-delay-ms` and `--unmanaged-bitrate` (v1.3.9 does not). For a local
build, point `ENCODER_BIN` at the binary with its bundled `libsrt.so.1.5` next to
it, or set `CTRLIRL_CODER_DEB` to a matching local Debian package when installing.
For a device image, use `docker compose build --build-arg CTRLIRL_CODER_DEB=ctrlirl-coder.deb`
with that package in the app build context.

When upgrading, remove any old `ENCODER_BIN` override for belacoder/ceracoder.
Replace `--ceracoder-conf`/`CERACODER_CONF` with `--encoder-conf`/`ENCODER_CONF`
if you need a custom path for the generated TOML. Saved bitrate settings are retained.

Run a role directly:

```sh
sudo bun client/backend/client.ts --role encoder
```

## Logging

The device client and the control server log through [Pino](https://getpino.io) to stdout — structured JSON in production, pretty-printed in a development terminal.

- `LOG_LEVEL` sets the minimum level (`trace | debug | info | warn | error | fatal`); defaults to `debug` in a dev terminal and `info` otherwise.
- The web UI's event log (the `--log-file` journal of recorded events) is a separate, operator-facing view — every recorded event also appears in the process log.

## Error reporting (Sentry)

The device client and the control server can report uncaught exceptions, unhandled rejections, and any `captureException()` call to [Sentry](https://sentry.io). It is entirely opt-in via environment variables:

- Set `SENTRY_DSN` in `.env` to enable reporting. Without it, all Sentry code paths are no-ops and nothing changes.
- Reports are tagged with a release built from the package name, version, and role — the control server is `name-server@version` (e.g. `ctrlirl-server@12.2.0`), and the device client is `name-<role>@version` (e.g. `ctrlirl-encoder@12.2.0`) — so you can tell at a glance which box reported. `SENTRY_RELEASE` overrides it if you need a custom value. Production runs use `NODE_ENV=production`, so events land in the production environment automatically.
- Telemetry is sampled: `tracesSampleRate` is `1.0` in development and `0.2` in production.
- Diagnostics-channel-based tracing works everywhere: the dev scripts and the Docker images preload `@sentry/bun/import`, and the compiled binaries get the SDK's build-time transform via [scripts/build_binary.ts](scripts/build_binary.ts). Source-map uploads are not enabled — they need a `SENTRY_AUTH_TOKEN` CI secret.

## Observability (Prometheus metrics)

Ctrl-IRL exposes Prometheus metrics natively — no external exporter. Device modules publish gauges/counters to a per-device registry; the device core pushes snapshots over the remote transport, and the control server aggregates the latest snapshot per project and renders everything in Prometheus text format at `GET /metrics`, authenticating with a **project token** (which also scopes which devices appear):

```bash
curl -H "Authorization: Bearer <project token>" http://ctrl-irl:8090/metrics
```

Server-native metrics (`ctrlirl_server_*`) track request duration and live WebSocket connections. The whole pipeline can be switched off with `CTRLIRL_METRICS_ENABLED=false` on the devices. Full metric catalogue, scrape config, alert rules and the add-a-metric recipe live in [docs/metrics.md](docs/metrics.md).
