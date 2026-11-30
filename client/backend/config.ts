/*
 * Device process settings: the core's CLI options (client/backend/options.ts)
 * and derived values. Modules parse their own options with shared/args.
 *
 * Every setting resolves in the same order: CLI flag > env var > config file
 * > default.
 */
import { argv, cli } from "../../shared/args";
import type { Role } from "../../shared/validate";
import { removeStaleTmps } from "./files";
import { coreOptions } from "./options";

export { argv, type Role };

const { config: CONFIG_PATH, "state-file": STATE_PATH } = cli({
    config: coreOptions.config,
    "state-file": coreOptions["state-file"],
}).parseSync();

// Device config: the permanent parameters (core settings + per-module config
// slices). The mutable per-module data sections (`state.data.*`) live in the
// separate state file. Live process state (pids, counters) is memory-only and
// never written to either file.
export const CONFIG_FILE = CONFIG_PATH;
/** State file: the per-module data sections, separate from the config file. */
export const STATE_FILE = STATE_PATH;
// A crashed run leaves `<file>.<hex>.tmp` orphans; a fresh boot is the safe
// moment to clear them (nothing else is mid-save on a single-device file).
await removeStaleTmps(CONFIG_FILE);
await removeStaleTmps(STATE_FILE);
// A fresh device (no config file) shows the setup wizard first
export const CONFIG_EXISTS = await Bun.file(CONFIG_FILE).exists();
export const STATE_EXISTS = await Bun.file(STATE_FILE).exists();
/** Config file contents at startup (null when missing or unreadable); state.ts builds on it. */
export const INITIAL_CONFIG = CONFIG_EXISTS
    ? ((await Bun.file(CONFIG_FILE)
          .json()
          .catch(() => null)) as Record<string, unknown> | null)
    : null;
/** State file contents at startup (null when missing/unreadable): the module data sections. */
export const INITIAL_STATE = STATE_EXISTS
    ? ((await Bun.file(STATE_FILE)
          .json()
          .catch(() => null)) as Record<string, unknown> | null)
    : null;

// The config file ranks between the env vars and the defaults. No role is a
// valid state: a fresh device (no config file) opens the setup wizard with no
// role selected and runs no modules until one is picked — the default role is
// only a CLI/install convenience, never a silent device role.
const persisted = Object.fromEntries(
    (
        [
            ["role", "role"],
            ["remote", "remoteUrl"],
            ["remote-token", "remoteToken"],
        ] as const
    ).flatMap(([option, key]) =>
        typeof INITIAL_CONFIG?.[key] === "string"
            ? [[option, INITIAL_CONFIG[key]]]
            : [],
    ),
);

const args = cli(coreOptions).config(persisted).parseSync();

// Event log shown in the web UI
export const LOG_FILE = args["log-file"];
export const DRY_RUN = args["dry-run"];
export const API_PORT = args.port;
export const API_HOST = args.host;
// Extra browser origins allowed to open the WebSocket (comma-separated, `*` = any)
export const ALLOWED_ORIGINS = args["allow-origin"]
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
// Outbound control connection: status is pushed to and requests accepted from this server.
export const REMOTE_URL = args.remote;
export const REMOTE_TOKEN = args["remote-token"];
export const REMOTE_INTERVAL = args["remote-interval"]; // periodic status push, seconds (0 = off)
// Throttled module pushes (e.g. link telemetry) to the control server, seconds (0 = off)
export const REMOTE_STATS_INTERVAL = args["remote-stats-interval"];
export const ROLE = args.role as Role | undefined;
