/*
 * The device core's CLI options (yargs), each with its env var counterpart.
 * Side-effect free: the install CLI declares them before the app graph
 * loads (for `--help` and the role/config it installs), config.ts parses
 * them for the running device. Modules declare their own options.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EnvOption, integer } from "../../shared/args";
import { CTRLIRL_CONFIG_DIR } from "../../shared/paths";
import { registeredRoleIds } from "../../shared/registry";
import { REMOTE_URL_RE } from "../../shared/validate";

const TMP = tmpdir();

export const coreOptions = {
    config: {
        type: "string",
        env: "CONFIG_FILE",
        default: join(CTRLIRL_CONFIG_DIR, "config.json"),
        describe: "Device config file",
    },
    "state-file": {
        type: "string",
        env: "STATE_FILE",
        default: "/var/lib/ctrlirl/state.json",
        describe: "Module data file",
    },
    "log-file": {
        type: "string",
        env: "LOG_FILE",
        default: join(TMP, "srtla_log.json"),
        describe: "Event log shown in the web UI",
    },
    "dry-run": {
        type: "boolean",
        env: "DRY_RUN",
        default: false,
        describe: "Log host changes instead of applying them",
    },
    port: {
        type: "number",
        env: "API_PORT",
        default: 8085,
        coerce: integer(1, 65535),
        describe: "Web UI / API port",
    },
    host: {
        type: "string",
        env: "API_HOST",
        default: "127.0.0.1",
        describe: "Web UI / API bind address",
    },
    "allow-origin": {
        type: "string",
        env: "ALLOWED_ORIGINS",
        default: "",
        describe: "Extra WebSocket origins (comma-separated, * = any)",
    },
    role: {
        type: "string",
        env: "ROLE",
        choices: registeredRoleIds(),
        describe: "Device role (default: the config file's)",
    },
    remote: {
        type: "string",
        env: "CONTROL_SERVER_URL",
        default: "",
        coerce: (url: string) => {
            if (url && !REMOTE_URL_RE.test(url))
                throw new Error(`"${url}" (expected a ws:// or wss:// URL)`);
            return url;
        },
        describe: "Control server URL (ws:// or wss://)",
    },
    "remote-token": {
        type: "string",
        env: "CONTROL_SERVER_TOKEN",
        default: "",
        describe: "Control server token",
    },
    "remote-interval": {
        type: "number",
        env: "CONTROL_SERVER_INTERVAL",
        default: 30,
        coerce: integer(),
        describe: "Status push to the control server, seconds (0 = off)",
    },
    "remote-stats-interval": {
        type: "number",
        env: "CONTROL_SERVER_STATS_INTERVAL",
        default: 2,
        coerce: integer(),
        describe: "Telemetry push to the control server, seconds (0 = off)",
    },
} as const satisfies Record<string, EnvOption>;
