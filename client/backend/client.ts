#!/usr/bin/env bun

/*
 * client.ts — the device process.
 *
 * The core brings up the generic services (persistent state, event log, the
 * local web UI / WebSocket API, the outbound control-server link, autostart)
 * and drives the modules discovered in client/modules/<id>/backend.ts.
 * Everything device-specific is a module: it parses its own CLI arguments,
 * owns its config sections and answers its own RPC methods (see
 * client/modules/README.md). The core names no module.
 *
 * The web UI/API is always on (`--host`/`--port`); the role comes from
 * `--role` (CLI / env / config file — no implicit default) and decides which
 * modules serve the box. Without a selected role no module runs: a fresh
 * device opens the setup wizard and stays there until a role is picked.
 *
 * Core client files (client/backend/):
 *   main.ts         the process: services, modules, signal handling
 *   config.ts       core settings (parsed CLI options) and derived values
 *   options.ts      core CLI options (yargs) and their env vars
 *   state.ts        persistent state (config file) — core settings + module sections
 *   modules.ts      module lifecycle: slices, start/stop, RPC ownership, status, setup
 *   module_core.ts  the process-services bag handed to modules
 *   capabilities.ts module-to-module capability bus
 *   methods.ts      core WebSocket API methods + dispatch
 *   push.ts         status / module-event / log pushes to the local UI and the control server
 *   api.ts          local HTTP server: web UI at / and the API at ws://host:port/ws
 *   remote.ts       outbound WebSocket to a remote control server (same protocol)
 *   eventlog.ts     persistent event log shown in the web UI (--log-file)
 *   autostart.ts    resume the last run on service start
 *
 * Usage:
 *   bun client/backend/client.ts [--config /path/to/config.json] [--dry-run]
 *   bun client/backend/client.ts --port 8085 --role <role>
 *   CONTROL_SERVER_TOKEN=secret bun client/backend/client.ts --remote wss://ctl.example.com/device
 * Module options are documented in the README.
 */
// Sentry first: the SDK must hook process-level handlers before any other
// module loads (no-op without SENTRY_DSN). Works for `bun run` and the
// compiled binary alike.
import "../instrument";
// Point the shared log sink at pino (no-op in the browser bundle, which
// never imports this file).
import "../../shared/log_sink";
import { ensureGeneratedManifests } from "../../shared/generated_manifests";
import { logger } from "../../shared/logger";

// The declarative install surface (handoff §13): `install`/`uninstall`/
// `reinstall`/`switch-from`/`validate` intercept here, BEFORE the app graph
// loads, so a subcommand never brings up the device process. `start` (the
// default) auto-installs the role's rules if its state is missing, then
// falls through to the app.
import { installCli } from "../install/cli";

// Child-process environment (apt/dpkg during install, ffmpeg, modem tools)
// is pinned: fixed locale, non-interactive dpkg prompts.
process.env["LANG"] = "C.UTF-8";
process.env["LANGUAGE"] = "C";
process.env["DEBIAN_FRONTEND"] = "noninteractive";

const outcome = await installCli();
if (outcome !== "start") process.exit(0);

// generated/ first: the application graph statically imports the manifests.
await ensureGeneratedManifests();
// Persistent-device safety net: a stray uncaught error — most often a native
// network error surfaced without a JS stack (e.g. a UDP errqueue
// ECONNREFUSED) — logs with full context and lets the process continue
// instead of dying. This is a last-resort backstop; the real fix is the
// per-socket `error` handler in udp_relay (relay.ts / virtual_interface.ts),
// which consumes network errors at the source.
process.on("unhandledRejection", (reason: unknown) => {
	logger.error(
		{ reason, err: reason instanceof Error ? reason : undefined },
		"Unhandled rejection",
	);
});
process.on("uncaughtException", (err: unknown) => {
	logger.error(
		{ err: err instanceof Error ? err : undefined, reason: err },
		"Uncaught exception",
	);
});
await import("./main");
