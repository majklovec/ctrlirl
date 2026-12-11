# Ctrl-IRL — User Operations Manual

This manual explains how to **turn on**, **operate**, and **configure** Ctrl-IRL — a Bun-based controller for [BELABOX](https://belabox.net/)-style bonded streaming. One module-driven device client runs the selected role, and an optional control server manages the fleet from a browser.

All screenshots in this manual were captured from a real running instance and are in [`docs/screenshots/`](screenshots/).

---

## Table of contents

1. [Overview](#1-overview)
2. [Roles](#2-roles)
3. [Requirements](#3-requirements)
4. [Turning the software on](#4-turning-the-software-on)
5. [First-run setup wizard](#5-first-run-setup-wizard)
6. [The device UI — daily operation](#6-the-device-ui--daily-operation)
7. [Device settings page — every option](#7-device-settings-page--every-option)
8. [Encoder options explained](#8-encoder-options-explained)
9. [Encoder SRTLA options explained](#9-encoder-srtla-options-explained)
10. [OBS Studio module & low-bitrate switcher](#10-obs-studio-module--low-bitrate-switcher)
11. [Optional modules & the Stream Deck module](#11-optional-modules--the-stream-deck-module)
12. [Control server operation](#12-control-server-operation)
13. [Command-line reference](#13-command-line-reference)
14. [Troubleshooting](#14-troubleshooting)

---

## 1. Overview

Ctrl-IRL captures a livestream on an **encoder** box and bonds it out over several network uplinks (multiple modems / Wi-Fi / Ethernet) with the SRTLA sender built into [ctrlirl-coder](https://github.com/majklovec/ctrlirl-coder) so that no single weak link can kill the stream. An optional **control server** ties everything together in a browser.

```mermaid
flowchart LR
    subgraph encoder box
        E[Encoder<br/>ctrlirl-coder<br/>+ GStreamer]
        M[Modems / interfaces]
    end
    E -- "SRTLA (bonded uplinks)" --> SRTLA[SRTLA receiver]

    subgraph obs box
        O[OBS Studio<br/>+ obs]
    end

    subgraph control server
        C[Ctrl-IRL control server]
        D[Dashboards]
    end
    E -. WebSocket .-> C
    O -. WebSocket .-> C
    C --- D
```

Typical topology:

```
encoder ──SRTLA (bonded)──▶ SRTLA receiver
                ▲
                └── control server (optional, WebSocket) ──┘
```

The encoder bonds the stream out over all uplinks with ctrlirl-coder's built-in SRTLA sender and sends it as SRTLA to the receiver (default `relay:6000`).

### Main parts of the program

| Part               | Entry point                | What it is                                                                                                                                                                                                  |
| ------------------ | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Device client**  | `client/backend/client.ts` | Runs every device role. Serves the local web UI + API on port **8085**, starts role modules, and (optionally) dials the control server.                                                                     |
| **Control server** | `server/main.ts`           | Central management server on port **8090**: user accounts, device list, per-user dashboards. Reaches devices over their _outbound_ WebSocket, so devices behind NAT / mobile networks are fully manageable. |

---

## 2. Roles

### Device roles

One device client, with roles defined in `client/roles/` (each declares the
modules and capabilities it runs) — choose one with `--role` or the first-run
wizard / settings page. **The UI only shows what applies to the active role.**

| Role            | Default? | What it does                                                                                                                                                                                                                                                                              | Needs root?             |
| --------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| `encoder`       | **yes**  | Runs [ctrlirl-coder](https://github.com/majklovec/ctrlirl-coder) with a GStreamer pipeline and bonds the stream out over all uplinks to the SRTLA receiver (default `relay:6000`) through its built-in SRTLA sender. Manages source routing, the uplinks file, and modems (ModemManager). | yes (bonding / routing) |
| `obs`           | no       | The `obs` module connects to OBS Studio, forwards events, and runs the low-bitrate scene switcher.                                                                                                                                                                                        | no                      |
| `broadcaster`   | no       | The `broadcaster` module receives SRTLA with `srtla_rec` and publishes RTMP outputs through ffmpeg.                                                                                                                                                                                       | no                      |
| `ctrlink_relay` | no       | The `ctrlink_relay` module bridges the shared LAN interfaces' L3 traffic transparently to the encoder (per-interface UDP relays); the SRTLA destination lives on the encoder.                                                                                                             | no                      |

### User roles (control server)

The control server keeps per-user profiles in a local SQLite database:
- **Admin** — the **first** account created at `/register` is automatically the administrator. Admins get an **Invitations panel** on the profile page to mint single-use invitation codes (optionally with an expiry) for other people to join.
- **User** — every later account needs a valid invitation code to register. Users see and control **only the devices that were registered with their own device tokens**, and only their own dashboards.
- **`local` profile** — with `--no-auth` (local testing) everything is mapped to one shared `local` admin profile; no tokens and no database are needed, dashboards are kept in memory only.

#### OAuth sign-in (Kick, Apple, Google, Twitch)

The login page offers third-party sign-in buttons for each configured provider. A first sign-in with a new identity **creates a regular account** (no password — OAuth accounts authenticate through the provider only); the account login is derived from the identity's email. If the identity's email matches an existing account's login, the identity is **linked** to that account instead of creating a new one.

Every provider is enabled by setting its environment variables (see `.env.example`); a provider with any variable missing is simply not offered. `--no-auth` disables all of them.

| Provider | Create the app at                                                       | Environment variables                                                       |
| -------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| Google   | [console.cloud.google.com](https://console.cloud.google.com) → OAuth client (Web)         | `AUTH_GOOGLE_CLIENT_ID`, `AUTH_GOOGLE_CLIENT_SECRET`                        |
| Twitch   | [dev.twitch.tv](https://dev.twitch.tv/console) → new client (implicit grant)             | `AUTH_TWITCH_CLIENT_ID`, `AUTH_TWITCH_CLIENT_SECRET`                        |
| Kick     | [kick.com/dashboard](https://kick.com/dashboard) → API access                      | `AUTH_KICK_CLIENT_ID`, `AUTH_KICK_CLIENT_SECRET`                            |
| Apple    | [developer.apple.com](https://developer.apple.com) → Services → Sign in with Apple + a key `.p8` file | `AUTH_APPLE_CLIENT_ID`, `AUTH_APPLE_TEAM_ID`, `AUTH_APPLE_KEY_ID`, `AUTH_APPLE_PRIVATE_KEY_PATH` |

Registering the control server's public URL matters: set `AUTH_BASE_URL` (e.g. `https://ctrl.example.com`) and add each provider's callback URL — `https://ctrl.example.com/auth/google/callback` (likewise for `twitch`, `kick`, `apple`) — to its redirect list. `AUTH_BASE_URL` defaults to `http://localhost:8090`, which is fine for local testing. Apple's private-key `.p8` file is read at boot.

Devices are _owned_ by the user whose **device token** was present when the device dialed in (`Authorization: Bearer <token>` on the `ws://<server>/device` connection).

---

## 3. Requirements

| Component                           | Needed for                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------- |
| [Bun](https://bun.sh) 1.x           | Everything (runtime)                                                                        |
| `srtla_rec` binary                  | `broadcaster` (SRTLA reception)                                                             |
| `ctrlirl-coder` + GStreamer         | `encoder`                                                                                   |
| `iproute2` + ModemManager (`mmcli`) | bonding & modem management (`encoder`)                                                      |
| `srtla_rec` + ffmpeg                | SRTLA-to-RTMP streaming (`broadcaster`)                                                     |
| OBS Studio with obs-websocket v5    | `obs` role, obs module, stats/chat dashboards                                               |
| TLS reverse proxy                   | production control server (`wss://` / `https://` are required for tokens + session cookies) |

For a local build, override the executable paths with `ENCODER_BIN` and `SRTLA_SEND_BIN` (see [Command-line reference](#13-command-line-reference)).

---

## 4. Turning the software on

### 4.1 The control server (recommended first step)

```sh
# control server — the first account is created at /register
bun server/main.ts --port 8090
```

Then open `http://<server>:8090/` in a browser — it redirects to `/login`.

**First account = admin.** Open `/register`, fill in a username and an 8+ character password, and create the account. The page tells you this is the first account and that it will get administrator privileges:

![Sign in page](screenshots/00-login.png)

_Sign in page — use it after creating the account._

![Create account page](screenshots/02-register.png)

_Create account page. For the very first account the invitation code is not needed; everyone after that receives a single-use code from an admin._

After that, create **device tokens** on the [profile page](#114-profile-password-tokens-invitations) — each device gets its own token.

### 4.2 The device

```sh
# Encoder: local web UI + API on :8085, watches interfaces, reloads the SRTLA uplinks
sudo bun client/backend/client.ts --role encoder --host 0.0.0.0

# Encoder: pick a pipeline and the SRTLA destination (default relay:6000) in the UI
bun client/backend/client.ts --role encoder --pipelines ./pipeline
```

Open `http://<device>:8085/`. **A fresh device (no config file yet) opens on the setup wizard** — walk through it in [section 5](#5-first-run-setup-wizard). Connecting the device to the control server:

```sh
# on each device — that device's owner token
CONTROL_SERVER_TOKEN=tok-alice-1 bun client/backend/client.ts --role encoder --remote wss://ctl.example.com/device
```

> [!NOTE]
> Use the environment variable `CONTROL_SERVER_TOKEN` (not `REMOTE_TOKEN`) — it is the variable the client reads. Placing assignments **after** `sudo` passes them to the command without a persistent shell environment.

### 4.3 Production deployments

#### systemd

Run the compiled binaries (`bun run build:client` / `bun run build:server`) as a service. The `.deb` package already ships a ready-made unit (`/lib/systemd/system/ctrlirl.service`, installed to 0.0.0.0:80 with `--install-deps`) and its maintainer scripts enable + (re)start it on install/upgrade — if you installed the deb, no unit file is needed. For manual deployments, example device unit (`/etc/systemd/system/ctrlirl.service`):

```ini
[Unit]
Description=Ctrl-IRL device
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/bun /opt/ctrlirl/client --config /var/lib/ctrlirl/config.json
Restart=always
User=root

[Install]
WantedBy=multi-user.target
```

The control server uses the same pattern with `server` (no `root` needed). Put role, control-server URL/token, and binary overrides in the config file (`--config`) or an `EnvironmentFile`. The device stores config at `--config` (default `~/.config/ctrlirl/config.json`) and module state at `--state-file` (default `/var/lib/ctrlirl/state.json`). Ensure the service can write both locations; the device creates the directories if necessary and permitted. To retain state from an earlier version that used `$TMPDIR/state.json`, move that file to the new path or set `--state-file` to its existing path.

#### Docker

`docker-compose.yaml` runs the whole stack — the control server plus encoder, OBS, and broadcaster device roles:

```sh
docker compose up -d --build
```

- **server** — the control server (`Dockerfile`, image `majkl/ctrlirl-control`), UI on `:8090`.
- **obs-client** — `client.ts --role obs`, using the `obs` module to connect to host OBS (`ws://host.docker.internal:4455`).
- **encoder** — `client.ts --role encoder`, runs `ctrlirl-coder`/GStreamer and bonds SRTLA out over the uplinks via ctrlirl-coder's SRTLA sender (`Dockerfile.device`, image `majkl/ctrlirl-device`).
- **broadcaster** — `client.ts --role broadcaster`, runs the `client/modules/broadcaster` receiver/publisher; configure RTMP destinations in device settings and expose its SRTLA receiver on UDP `5001`.

All device roles use `Dockerfile.device`, which includes the module runtime and required streaming tools. The **encoder** container grants the `NET_ADMIN` capability because at startup it builds per-uplink policy routing (`ip rule add` + route tables) and watches interfaces with `ip monitor`; without it the encoder logs `ip rule add … Operation not permitted` and exits. The OBS role does not need the capability. On the default bridge network the encoder's routing changes act on the container's own namespace; for real bonded uplinks on the host's raw interfaces run the encoder with `network_mode: host`.

#### Armbian image (Orange Pi 5 Plus)

Older Armbian images bundle ceracoder. For this app version, install a compatible `ctrlirl-coder` package and remove any `ENCODER_BIN` override for the old binary. Keep the image's Rockchip GStreamer plugins; `srtla_send` is no longer needed.

---

## 5. First-run setup wizard

A fresh device opens on a **setup wizard** instead of the normal UI. The wizard has one step per topic; for the _encoder_ role the full order is **Language → Device role → Identity → Control server → Encoder → Review**.

**Save validates everything, writes the initial config file, dials the control server, and brings the role up.** From then on the normal UI is shown and the wizard is never offered again.

### Step 1 — Language

Pick the interface language (12 languages are available). It can be changed at any time from the language select in the header.

![Wizard: language](screenshots/01-wizard-language.png)

### Step 2 — Device role

Choose one of the device roles (defined in `client/roles/`):
- **Encoder** — "Captures a GStreamer pipeline and sends it over SRTLA"
- **OBS** — connects to OBS Studio and enables the OBS controller.
- **Broadcaster** — receives SRTLA and publishes RTMP outputs.
- **CtrLink Relay** — bridges the shared LAN interfaces to the encoder.

Selecting _Encoder_ inserts the Encoder step into the wizard (as in the screenshot).

![Wizard: role](screenshots/03-wizard-role.png)

### Step 3 — Identity

How the device identifies itself to the control server:
- **Device name (hostname)** — lowercase letters, numbers, dots and hyphens, max 64 characters.
- **Accent color** — the header color of the device UI.

![Wizard: identity](screenshots/04-wizard-identity.png)

### Step 4 — Control server

Optional connection to a central server:
- **Control server URL** — e.g. `ws://192.168.1.10:8090/device` (or `wss://…` behind TLS).
- **Control token** — one of the device tokens minted on the owner's profile page. Leave both empty to run standalone (local UI only).

![Wizard: control server](screenshots/05-wizard-control.png)

### Step 5 — Encoder

Encoder-specific fields for the capture pipeline:
- **Output transport** — **SRT** sends directly to an SRT receiver using the system route; **SRTLA** (default) bonds the selected uplinks to an SRTLA receiver. Both use ctrlirl-coder's native output, not a separate sender. Stop the stream before changing transport.
- **Stream host / port** — the receiver's hostname or IP and listening port for the selected transport. An SRT receiver and an SRTLA receiver are not interchangeable.
- **Pipeline** — one of the GStreamer pipeline files under `--pipelines`, grouped by subdirectory (e.g. `generic/h265_v4l_mjpeg_1080p`). The list is preselected from disk; see [Encoder options](#8-encoder-options-explained) for what the rest of the fields mean.
- **Min / Max bitrate (kbps)** — the live video bitrate window (defaults 300 / 5000).
- **Audio source** — which ALSA audio card to capture ("Pipeline default" keeps whatever the pipeline says).
- **Audio codec** — AAC or Opus.
- **Audio delay (ms)** — audio-to-video alignment offset.
- **SRT latency (ms)** — SRT transmission latency (default 2000).
- **Stream ID** (optional) — the SRT stream ID announced to the receiver.
- **Bitrate overlay** — draws the current bitrate on the stream.

The encoder card offers the same transport selection. The saved selection is
restored by autostart; older configurations without a selection keep SRTLA.
`stream.start` accepts `sink: "srt"` or `sink: "srtla"` and the existing
`remoteHost` / `remotePort` fields. Ctrlirl writes `sink` and `[srt].uri` for
direct SRT, or `[srtla].receiver_host`, `receiver_port` and `uplink_ips` for
SRTLA. Latency, stream ID and bitrate control apply to both; the scheduler,
uplink reloads and per-link telemetry apply only to SRTLA.

![Wizard: encoder](screenshots/06-wizard-encoder.png)

### Step 6 — Review & save

Review all choices (go back to change anything), then:
- **Autostart** — "Start the saved stream automatically after restart."
- **Save configuration** — writes the config, dials the control server, brings the role up.

The confirmation reads: _"Configuration saved. Restart the service to apply the selected role, hostname and control server."_

![Wizard: review](screenshots/08-wizard-review.png)

After saving, the normal device UI appears — [next section](#6-the-device-ui--daily-operation).

---

## 6. The device UI — daily operation

The main page (`http://<device>:8085/`) shows one card per capability of the active role. In the header you find: the **language select**, the **Autostart checkbox** ("Set startup to autostart or manual"), the **role badge**, the **connection status** to the control server, and the **Device settings** gear link.

### 6.1 Encoder device

![Encoder device main page](screenshots/12-device-main-encoder.png)
_Encoder device: Encoder, Interfaces, Modems and Log cards (SSH lives in the [modules panel](#74-ssh))._

### 6.2 Encoder card

| Field / group               | Meaning                                                                                                                                                                                                                 |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **State**                   | `stopped`, `running`, `restarting`.                                                                                                                                                                                     |
| **Encoder**                 | `ctrlirl-coder` on current devices.                                                                                                                                                                                     |
| **Pipeline**                | Currently selected pipeline, e.g. `generic/h265_v4l_mjpeg_1080p`. Change from the list below.                                                                                                                           |
| **Target**                  | (standalone encoder only) the SRT endpoint the stream is sent to: `host:port / stream ID`.                                                                                                                              |
| **Bitrate**                 | `min 300 / max 5000 kbps` — editable; **Apply bitrate** reloads the generated TOML on SIGHUP, without restarting the encoder.                                                                                           |
| **Latency**                 | `2000 ms (audio delay 0 ms)` — SRT latency + audio delay.                                                                                                                                                               |
| **Audio**                   | Audio source + codec (`AAC`/`Opus`).                                                                                                                                                                                    |
| **Started / Restarts**      | Since when the stream runs; how many times it auto-restarted.                                                                                                                                                           |
| **Encoder bitrate control** | Choose **Adaptive (RTT + buffer)**, **AIMD (TCP-style)** or **Fixed bitrate** and tune the steps, intervals, and congestion multiplier. **Apply settings** applies them live on pipelines with a named bitrate control. |
| **Start / Stop**            | Starts/stops the encoder process.                                                                                                                                                                                       |

### 6.3 Interfaces card

Per network interface: **Bond checkbox** ("Include in bond" — the uplinks the encoder will bond), **Interface** name + speed (e.g. `eth0 · 10 Gb/s`) and CIDR, **Signal** (for modem interfaces), **Network** (the policy-routing table it maps to). The **Reconfigure** button reapplies routing after changes.

### 6.4 Modems card

Shows every ModemManager modem: IMEI, operator, registration, signal — with actions to **enable / disable / connect / disconnect / reset** each one. Modems appear as `modem #N` entries in the Interfaces card's bond selection. With no modems: _"No modems found (ModemManager)."_

For each connected modem, the device sends a small UDP DNS query every 15 seconds through its active bearer to `1.1.1.1:53`. When the modem's bearer has a global IPv6 address, a second probe goes to `2606:4700:4700::1111:53` (Cloudflare v6) over the same bearer, so the keepalive covers both stacks of a dual-stack CGNAT link. Configure the IPv4 target with `--modem-keepalive-target` / `MODEM_KEEPALIVE_TARGET`, its UDP port with `--modem-keepalive-port` / `MODEM_KEEPALIVE_PORT`, the IPv6 target with `--modem-keepalive-v6-target` / `MODEM_KEEPALIVE_V6_TARGET`, its port with `--modem-keepalive-v6-port` / `MODEM_KEEPALIVE_V6_PORT`, and the interval in milliseconds with `--modem-keepalive-ms` / `MODEM_KEEPALIVE_MS` (minimum 5000). The dot flashes green when the local UDP sends succeed and gradually fades to gray until the next send; it does not confirm delivery. A red dot indicates a local error, which is also logged. The modem install configuration sets the host TCP keepalive time to 60 seconds; this only affects sockets that enable TCP keepalive.

### 6.5 Log card

A persistent event log — every action (configuration changes, bitrate changes, bond toggles, module starts/stops, modem events) with a timestamp and severity. It is written to `--log-file` and survives restarts.

New encoder entries show the message and any error details without repeating the timestamp or severity in the message body.

### 6.6 Autostart

Tick **Autostart** in the header (or call `autostart.set`) to resume the last stream whenever the service starts. It **retries every 5 s** until it succeeds (capture card, uplinks, or receiver not ready yet); any manual Start/Stop cancels a pending retry.

---

## 7. Device settings page — every option

Open the gear icon in the device header → **Device settings**. The notice at the top explains the two save behaviors:

> _"Settings are re-applied on the control server after saving."_ and
> _"The new role takes effect after restarting the device service."_

![Device settings page](screenshots/10-device-settings.png)

| Option                 | Meaning                                                                                                                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hostname**           | The device's display name (lowercase letters, numbers, dots and hyphens, max 64 chars). The UUID — the fixed identity on the control server — stays unchanged and survives hostname changes.         |
| **Device role**        | `encoder` / `obs` / `broadcaster`. Changing the role requires a service restart.                                                                                                                     |
| **Accent color**       | Header color of the device UI.                                                                                                                                                                       |
| **Control server URL** | `ws://…`/`wss://…` endpoint of the control server (`…/device`). Saving re-dials the control server, so the device re-registers with its new URL, token, hostname and role without a service restart. |
| **Remote token**       | Device token of the owning user. Placeholders: `configured (leave blank to keep)` / `not configured`.                                                                                                |
| **Save settings**      | Persists everything and re-applies it on the control server.                                                                                                                                         |

### 7.1 Pipelines

GStreamer pipeline files on the device. **Group subfolders become pipeline groups** (e.g. `generic/`, `jetson/`, `rk3588/`, `n100/`, `pip/`, `test/`); pipelines imported from a repository live under the repository's folder. Each group shows its pipeline count with **New pipeline / Edit / Delete** actions. The pipeline manager lists, creates, edits and deletes the files on disk.

**Pipeline editor** (at `/pipelines/new/`, or _Edit_ on an existing one):

![Pipeline editor](screenshots/11-pipeline-editor.png)
- **Pipeline path** — `group/name` (e.g. `test/x264_test_pattern`). New files are written under `--pipelines` at that path.
- **Pipeline content** — the GStreamer launch string, with syntax highlighting. **Element colours** legend: source, sink, parser, demuxer, muxer, decoder, encoder, converter, filter, other, caps, key-pad, value.
- **Save (Ctrl+S)** — a file must contain a non-empty GStreamer launch string (at least one `!` between elements) to be saved.

> Every pipeline must match the available hardware and GStreamer plugins on the device — e.g. Rockchip pipelines use `mpph265enc`, which is not available on a generic x86 host. If the UI reports _Pipeline is empty_, select another pipeline or restore the file.

### 7.2 Pipeline repositories

Pipelines can be imported from GitHub:
- **Add repository** — `author/repository` format. Files below the repository's `pipeline/` directory are **imported recursively** into `PIPELINES_DIR/author/repository/` and re-imported after every git pull.
- Each repository shows a **pipeline count** badge with:
  - **Update** — refresh just that repository.
    - **Update all** — refresh every configured repository, replacing local files so deleted upstream pipelines are removed too.
    - **Remove** — remove the repository _and_ its imported pipeline files.

### 7.3 OBS connection

_Connection to OBS Studio used by the obs module. The module is restarted after saving._
- **OBS WebSocket URL** — e.g. `ws://127.0.0.1:4455`.
- **OBS password** — the password configured in OBS Studio (Settings → General/Stream). Leave blank to keep the current one.

### 7.4 SSH

_Manage this box's SSH server — start and stop it, choose the login account, and set or reset its password._

The SSH settings live in the **Modules** panel on the settings page — press **Edit** on the SSH row.
- **User** — the login account (default `root`).
- **Password** — the account's password, always visible (the device reports it in the clear). The staged value is applied to the account when SSH starts.
- **Start / Stop** — the SSH server.
- **New password** — generates a fresh password and fills the **Password** field so it can be copied. _Can be generated only while SSH is stopped — stop SSH first._
- **Save** — persists the login account and stages the password; the password is applied to the account when SSH starts.

---

## 8. Encoder options explained

Every option an encoder exposes (wizard step, encoder card, settings):

| Option                                            | What it means                                                                                                                                                                                                                                                   |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Pipeline**                                      | The GStreamer launch string `ctrlirl-coder` will run. Pipeline ids are paths under `--pipelines`, e.g. `rk3588/h265_hdmi_1440p25`. Pipelines must end in `appsink name=appsink`; audio-only and fixed hardware pipelines can run without a named video encoder. |
| **Min bitrate (kbps)**                            | Lower bound of the live video bitrate window.                                                                                                                                                                                                                   |
| **Max bitrate (kbps)**                            | Upper bound of the live video bitrate window. The change is written to TOML and reloaded on SIGHUP.                                                                                                                                                             |
| **Audio source**                                  | ALSA audio card to capture. `Pipeline default` keeps whatever the pipeline defines; picking a specific card rewires the audio source element.                                                                                                                   |
| **Audio codec**                                   | `AAC` or `Opus` — the audio encoder used in the outgoing SRT stream.                                                                                                                                                                                            |
| **Audio delay (ms)**                              | Positive values delay audio at `a_delay`; negative values delay video at `v_delay`.                                                                                                                                                                             |
| **SRT latency (ms)**                              | SRT transmission latency for the encoder→receiver link (default 2000 ms).                                                                                                                                                                                       |
| **Stream ID** (optional)                          | The SRT stream ID announced to the receiver; leave empty for untagged SRT.                                                                                                                                                                                      |
| **Bitrate overlay**                               | Draws the current live bitrate onto the video.                                                                                                                                                                                                                  |
| **Stream host / SRT port / Stream ID**            | The SRTLA destination the encoder sends to (default `relay:6000`).                                                                                                                                                                                              |
| **Bitrate balancer**                              | `Adaptive (RTT + buffer)` adjusts bitrate from RTT and buffer pressure; `AIMD (TCP-style)` uses additive increase and multiplicative decrease; `Fixed bitrate` keeps the configured maximum.                                                                    |
| **Increase step (kbps) / Increase interval (ms)** | How much and how often the balancer may raise the bitrate.                                                                                                                                                                                                      |
| **Decrease step (kbps) / Decrease interval (ms)** | How much and how often the balancer may lower the bitrate.                                                                                                                                                                                                      |
| **Congestion multiplier**                         | Fraction of the bitrate kept on congestion.                                                                                                                                                                                                                     |

---

## 9. Encoder SRTLA options explained

| Option                    | What it means                                                                                                                                                                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SRTLA Remote host**     | The SRTLA receiver's host name/IP (the bonded uplink target).                                                                                                                                                                      |
| **SRTLA Remote port**     | The receiver's port (default 5000).                                                                                                                                                                                                |
| **Scheduler**             | `Enhanced` (default) — the improved SRTLA link-scheduling algorithm; `Classic` — the original scheduler. Applied live by reloading ctrlirl-coder (SIGHUP).                                                                         |
| **Bond (per interface)**  | Which interfaces participate in the bonded send. On startup the encoder builds per-uplink policy routing (`ip rule` + route tables) so each uplink leaves through its intended interface; the **Reconfigure** button reapplies it. |
| **Uplinks file**          | `--uplinks` file consumed by ctrlirl-coder's SRTLA sender (one IP per participating uplink).                                                                                                                                       |
| **Coder API**             | `--coder-api` address where ctrlirl-coder serves live per-link stats (`/srtla`).                                                                                                                                                   |
| **Start / Stop / Reload** | Lifecycle of the bonded stream; Reload re-reads uplinks and mode (SIGHUP).                                                                                                                                                         |

> [!IMPORTANT]
> The encoder needs root (or the `NET_ADMIN` capability in Docker) to create the policy routes; without it it logs `ip rule add … Operation not permitted` and exits.

---

## 10. OBS Studio module & low-bitrate switcher

The **obs** module owns the [obs-websocket](https://github.com/obsproject/obsproject/obs-websocket) (v5) connection to a paired OBS Studio instance and forwards its events into the device event stream. Configure it in **Settings → OBS connection** (URL + password; the module is restarted after saving). Its module config form offers:

| Option                               | Meaning                                                                 |
| ------------------------------------ | ----------------------------------------------------------------------- |
| **OBS WebSocket URL** / **Password** | Connection to OBS Studio (leave blank to keep the stored password).     |
| **Subscribe to scene events**        | Also forward scene-change events (used by dashboards and the switcher). |

The OBS Studio card then shows: **Current scene**, **Scene list** (with per-scene switch buttons), **Streaming** / **Recording** / **Studio mode** state, **Output** (mic live/muted + mute/unmute), **Audio level**, and **Start/Stop stream**, **Start/Stop recording**, **Screenshot**, **Refresh**.

### 10.1 Low-bitrate switcher

A state machine that watches the SRT/OBS metrics and automatically switches OBS between **normal / low / offline** scenes when the uplink degrades:

| Group    | Option                                          | Meaning                                                                                                                                                                                              |
| -------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| —        | **Low-bitrate switcher** (checkbox)             | Master on/off. _No engine running yet. Set the OBS SRT source above, pick the scenes, and save — the switcher starts once its config is stored._                                                     |
| —        | **OBS SRT source**                              | Name of the SRT input in OBS whose stats drive the switcher. If no stats arrive: _No SRT stats from OBS — check that obs-websocket 5 is loaded and the source name matches the SRTLA source in OBS._ |
| Triggers | **Low bitrate (kbps)**                          | Below this SRT bitrate → switch to the low-bitrate scene.                                                                                                                                            |
| Triggers | **Offline bitrate (kbps)**                      | Below this → the link is considered down → offline scene.                                                                                                                                            |
| Triggers | **RTT (ms)**                                    | Round-trip time above this counts as degraded.                                                                                                                                                       |
| Triggers | **Retry attempts**                              | How many failed polls before the degradation is accepted.                                                                                                                                            |
| Triggers | **Poll interval (ms)**                          | How often SRT stats are read.                                                                                                                                                                        |
| Triggers | **Automatic switching**                         | Allow the engine to switch scenes by itself.                                                                                                                                                         |
| Triggers | **Switch back instantly on recovery**           | Return to the normal scene as soon as quality recovers (instead of waiting out a hysteresis window).                                                                                                 |
| Triggers | **Only switch while streaming**                 | Don't switch scenes during idle time.                                                                                                                                                                |
| Triggers | **Write log to file**                           | Persist the switcher's decision log.                                                                                                                                                                 |
| Scenes   | **Normal**                                      | The scene used at full quality.                                                                                                                                                                      |
| Scenes   | **Low bitrate**                                 | The scene used when the trigger fires.                                                                                                                                                               |
| Scenes   | **Offline**                                     | The scene used when the link is down.                                                                                                                                                                |
| Scenes   | **Starting (optional)** / **Ending (optional)** | Scenes shown for the transition in/out.                                                                                                                                                              |
| Scenes   | **Privacy (optional)**                          | Scene shown while the offline condition persists (e.g. "be right back").                                                                                                                             |

The status table tracks the engine per link: **State** (`normal` / `low bitrate` / `offline` / `idle`), **SRT bitrate**, **SRT RTT**, **Desired** (target scene), **Program scene**, **retry** counter and **Last update**.

---

## 11. Optional modules & the Stream Deck module

A **module** is a self-contained feature (e.g. OBS, SRTLA, Stream Deck) that a
device can run. Some modules are required by the device's role; others are
**optional** — the role can run them, but they start **disabled** so a device
only uses what it needs. Optional modules are:
- **Enabled on demand** — in the device UI, open **Modules** (the Modules
  tab / panel) and toggle a module on. Its module (and its dependencies,
  such as a network or OBS connection) is started only then; disabling it
  stops it.
- **Configured inline** — expanding an optional module reveals its config
  form (e.g. the OBS WebSocket URL + password, the Stream Deck deck model /
  keymap). Saving a form re-applies the module.

Two places surface this:
- **The setup wizard (role step)** — right after you pick a device role, the
  _Optional modules_ block lists the modules that role supports (OBS,
  Stream Deck). Tick the ones you want and fill their forms, then continue.
  On **Encoder** and **OBS** roles; each checkbox reveals that module's
  settings.
- **The Modules panel in Settings** — toggle and configure optional modules
  at any time after setup.

### 11.1 Stream Deck

The **streamdeck** module reads an [Elgato Stream
Deck](https://www.elgato.com/stream-deck) (USB) and treats each press as an
addressable event:
- **`streamdeck.press` / `streamdeck.release`** — pushed to the device event
  stream, so dashboards (e.g. a Buttons widget) can react to any key.
- **`streamdeck.events`** — a capability a module can subscribe
  to (in its config, e.g. the encoder reacts to a scene/switch key, OBS to a
  record key) without knowing about the hardware.

Each key gets a label (shown on the card) and an optional **event id** (the
name other modules subscribe to). If no deck is present the module starts idle
and logs once — a missing deck never breaks the pipeline.

> **Linux udev note.** On Linux the deck is a USB HID device. If it is not
> visible (permissions), add a udev rule matching the Elgato vendor
> (VID `0xd208`) granting access, then re-plug. See the module's
> `install/udev` spec for the shipped rule.

The **Stream Deck** card shows the connected deck (model, key count), the
current **key → event** mapping, and a live log of presses.

---

## 12. Control server operation

Start it (`bun server/main.ts --port 8090`), sign in, and manage the fleet.

### 11.1 Device list

![Control server device list](screenshots/14-control-devices.png)

The table shows every device owned by the signed-in user:

| Column            | Meaning                                                                                                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Device**        | Hostname + UUID.                                                                                                                 |
| **Role**          | `encoder` / `obs` / `broadcaster` (badges).                                                                                      |
| **Status**        | `online` / `offline` (with _last seen_ time), `stale` if it stopped reporting.                                                   |
| **Connected**     | Live WebSocket connection of the device.                                                                                         |
| **Stream**        | `streaming` / `stopped` / `no links` badge.                                                                                      |
| **Bitrate / max** | Current live bitrate vs. the configured max.                                                                                     |
| **Links**         | Bonded uplinks: per-link share of total throughput, min RTT, quality (`up` / `weak` / `stalled` / `timed out` / `sole carrier`). |
| **Encoder**       | State chip of the encoder process.                                                                                               |

Click a device to open its **device page**.

### 11.2 Device page (`/d/<id>/`)

![Control server device page](screenshots/15-control-device-page.png)

The device page renders the **same cards** as the device's own UI (Encoder, Interfaces, Modems, Log) but is served by the control server, which forwards every command to the device over its outbound connection — so you can operate devices behind NAT or on mobile networks from anywhere. It additionally has the **Autostart** checkbox and a **Device settings** link in its header. All start/stop/reload/configure actions work exactly as described in [section 6](#6-the-device-ui--daily-operation).

### 11.3 Profile — password, tokens, invitations

Reach it from the username menu in the header.

![Profile page](screenshots/16-control-profile.png)
- **Change password** — current password + new password (8+ chars) + confirmation.
- **Device tokens** — **Add token** mints a fresh token; **click to copy** the value; **Remove** revokes. _"No tokens yet. Add one so your devices can connect."_ Each device you want to manage should connect with one of your tokens (`--remote-token` / `CONTROL_SERVER_TOKEN`).
- **Invitations** (admin only) — **Create invitation** mints a single-use code (optionally with an expiry) that someone pastes into the [register page](screenshots/02-register.png). _"No invitations yet. Create one so someone can join."_

### 11.4 Dashboards

Per-user, persisted to SQLite, live-updating (a shared feed streams widget data to every open view).

![Dashboards list](screenshots/17-control-dashboards.png)
- **Create a new dashboard** — type a name (e.g. _Streaming_) and press **Create**.
- Each row: **Name** (links to the view page), **Widgets** count, and **View / Edit / Delete** actions.

**Add widget** — pick a type:

![Add widget page](screenshots/18-dashboard-add.png)

Widgets are of two kinds:
- **Device widgets** — a live status card per device: `encoder`, `obs`, or `broadcaster`, depending on the device's role and enabled modules. The type list shows one entry per connected device.
- **Channel widgets** — device-independent: **Stats** (YouTube/Twitch/Kick viewer counts) and **Chat** (merged chat feeds).

**Dashboard view page:**

![Dashboard view](screenshots/19-dashboard-view.png)

**Edit page / view page options:**

| Option                                    | Meaning                                                                                                                                                                                                                                                                                                                                                          |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rename**                                | Inline name field in the edit header.                                                                                                                                                                                                                                                                                                                            |
| **+ Add widget / Remove (×)**             | Add or delete widgets.                                                                                                                                                                                                                                                                                                                                           |
| **⠿ drag handle**                         | Rearrange widgets in the grid.                                                                                                                                                                                                                                                                                                                                   |
| **Width: third / half / full**            | Widget grid width (4 / 6 / 12 columns).                                                                                                                                                                                                                                                                                                                          |
| **Move up / Move down**                   | Reorder widgets vertically.                                                                                                                                                                                                                                                                                                                                      |
| **New messages: On top / At the bottom**  | Chat message insertion order.                                                                                                                                                                                                                                                                                                                                    |
| **History lines**                         | How many chat messages are buffered/rolled back.                                                                                                                                                                                                                                                                                                                 |
| **Channel settings** (chat/stats widgets) | **YouTube channel** (channel ID or handle), **Twitch channel**, **Kick channel** — configured independently; stats polls each source every 30 s and charts viewer counts plus the combined total (1 h window). _Not configured – set a channel name_ until filled in. A **TikTok channel** and an independent **Kick (independent)** variant are also available. |
| **Enter fullscreen / Exit fullscreen**    | Fullscreen the whole dashboard.                                                                                                                                                                                                                                                                                                                                  |
| **Done**                                  | Leave edit mode back to the view.                                                                                                                                                                                                                                                                                                                                |
| **Hide**                                  | Hide a widget's content area.                                                                                                                                                                                                                                                                                                                                    |

A widget for a device whose module is off shows _Module disabled on device_; a widget whose device vanished shows _No device_.

---

## 13. Command-line reference

### 13.1 Device client (`client/backend/client.ts`)

Every flag has an environment-variable counterpart. Resolution order: **CLI flag > env var > config file > default**.

| Option                    | Env                             | Default                         | What it does                                                                                                                                                                           |
| ------------------------- | ------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--role`                  | `ROLE`                          | —                               | A role defined in `client/roles/` (`encoder`, `obs`, `broadcaster`, `ctrlink_relay`). Without a selected role no module runs — the web UI (setup wizard) stays up until one is picked. |
| `--host`, `--port`        | `API_HOST`, `API_PORT`          | `127.0.0.1`, `8085`             | Local web UI and WebSocket API (`/ws`), always on.                                                                                                                                     |
| `--allow-origin`          | `ALLOWED_ORIGINS`               | —                               | Extra browser origins for `/ws` (comma-separated, `*` = any).                                                                                                                          |
| `--config`                | `CONFIG_FILE`                   | `~/.config/ctrlirl/config.json` | Device config — persistent identity and setup (username/password, hostname, role, remote control link, …) plus module config slices. The directory is created if missing.              |
| `--state-file`            | `STATE_FILE`                    | `/var/lib/ctrlirl/state.json`   | Device state — the per-module data sections (modems, SRTLA target, …). The directory must be writable by the device process.                                                           |
| `--uplinks`               | `UPLINKS_FILE`                  | `$TMPDIR/srtla_ips.txt`         | Uplinks file for the SRTLA sender.                                                                                                                                                     |
| `--debounce-ms`           | `DEBOUNCE_MS`                   | `1500`                          | Interface-event debounce in ms.                                                                                                                                                        |
| `--pipelines`             | `PIPELINES_DIR`                 | `~/.config/ctrlirl/pipeline`    | Pipeline files, including subdirectories. On first run the directory is created and the pipelines shipped with the build are copied into it (existing entries are never overwritten).  |
| `--encoder`               | `ENCODER_BIN`                   | `ctrlirl-coder`                 | Compatible `ctrlirl-coder` executable.                                                                                                                                                 |
| `--encoder-conf`          | `ENCODER_CONF`                  | `$TMPDIR/ctrlirl-coder.toml`    | Generated TOML, re-read by the encoder on SIGHUP.                                                                                                                                      |
| `--coder-api`             | `CTRLIRL_CODER_API`             | `127.0.0.1:8899`                | ctrlirl-coder API address (`/srtla` link stats).                                                                                                                                       |
| `--log-file`              | `LOG_FILE`                      | `$TMPDIR/srtla_log.json`        | Persistent event log shown in the web UI.                                                                                                                                              |
| `--remote`                | `CONTROL_SERVER_URL`            | —                               | Control server, e.g. `wss://ctl.example.com/device`.                                                                                                                                   |
| `--remote-token`          | `CONTROL_SERVER_TOKEN`          | —                               | Device token. **Prefer the env var** (keeps it out of `ps`).                                                                                                                           |
| `--remote-interval`       | `CONTROL_SERVER_INTERVAL`       | `30`                            | Periodic status push in seconds (`0` = only on change).                                                                                                                                |
| `--remote-stats-interval` | `CONTROL_SERVER_STATS_INTERVAL` | `2`                             | SRTLA link-stats push interval in seconds.                                                                                                                                             |
| `--dry-run`               | `DRY_RUN`                       | —                               | Print `ip`/process actions instead of running them (safe testing).                                                                                                                     |
| `--version`               | —                               | —                               | Print the app version and exit (also shown by `--help` / `-h`).                                                                                                                        |

### 13.2 Control server (`server/main.ts`)

| Option             | Env                          | Default           | What it does                                                                                                                  |
| ------------------ | ---------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--host`, `--port` | `SERVER_HOST`, `SERVER_PORT` | `0.0.0.0:8090`    | Listen address. Run behind a TLS reverse proxy in production (device tokens and the session cookie need `wss://`/`https://`). |
| `--db`             | `DB_FILE`                    | `database.sqlite` | SQLite database: users, device tokens, dashboards.                                                                            |
| `--storage`        | `STORAGE_DIR`                | `assets`          | Directory the asset files are saved to (the database keeps only the metadata).                                                |
| `--no-auth`        | `NO_AUTH`                    | —                 | Local testing only — one shared `local` profile, no tokens needed (no database; dashboards are kept in memory only).          |
| `--version`        | —                            | —                 | Print the app version and exit (also shown by `--help` / `-h`).                                                               |

### 13.3 Module-specific settings

OBS connection fields are owned by `obs` and can be supplied through `OBS_URL` / `OBS_PASSWORD` or the device setup and settings pages. Broadcaster outputs, ffmpeg profiles, and SRTLA receiver settings are owned by `client/modules/broadcaster`; there is no separate client entrypoint or transport.

---

## 14. Troubleshooting

| Symptom                                                    | What to check                                                                                                                                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Wizard doesn't advance**                                 | Validation is silent — a required field is empty/invalid (hostname format, missing pipeline, ports). Fill every step's fields; selects start on a placeholder option that must be replaced. |
| **"Pipeline is empty"**                                    | The selected pipeline file is empty or whitespace-only. Select another pipeline in the Encoder card or restore/create the file in Settings → Pipelines.                                     |
| **Pipeline won't start**                                   | Pipeline/hardware mismatch (e.g. Rockchip `mpph265enc` on x86) or missing GStreamer plugins. Pick a pipeline from a group matching your hardware.                                           |
| **Encoder exits: `ip rule add … Operation not permitted`** | Missing root / `NET_ADMIN`. Run as root (systemd) or add the capability in Docker.                                                                                                          |
| **Encoder `restarting` forever**                           | Watch Restarts + Log card; usually a dead capture device or pipeline crash.                                                                                                                 |
| **Device shows `offline` on the control server**           | Device not running, or URL/token wrong — the last push is shown with _last seen_. Fix `--remote` / `--remote-token` (or Settings → Control server URL / Remote token).                      |
| **"stale, …"**                                             | Device connected but not reporting — network problem between device and server, or `--remote-interval`/`--remote-stats-interval` too long.                                                  |
| **No SRT stats in the switcher**                           | obs-websocket v5 not loaded in OBS, or the _OBS SRT source_ name doesn't match the SRT input in OBS.                                                                                        |
| **Can't set a new SSH password**                           | Stop SSH first — a new password can be generated only while SSH is stopped.                                                                                                                 |
| **Register fails with invitation errors**                  | _inviteInvalid / inviteUsed / inviteExpired_ — ask an admin for a fresh code; only the very first account registers without one.                                                            |
| **Device settings saved but role unchanged**               | Expected: _"The new role takes effect after restarting the device service."_                                                                                                                |
| **Docker encoder doesn't bond the host's uplinks**         | On the bridge network routing changes only affect the container namespace — run the encoder with `network_mode: host`.                                                                      |

### Common log events (Log card)

Configuration changes, `Bitrate set to min X / max Y kbps`, `Bond toggle` (`eth0 toggled in bond` / `Bond selection updated`), `Mode set to enhanced|classic`, module enabled/disabled/configured, modem connected/disabled/reset, pipeline created/updated/deleted — each with a timestamp and severity, persisted in `--log-file`.

---

_See also: [README](../README.md) for architecture and development, [client/modules/README.md](../modules/README.md) for the module system, and the i18n catalogs in `i18n/` for the 12 supported languages._
