/*
 * Speedtest module settings: CLI flag > env > default (shared/args).
 * The data dir holds the server-list cache and the auto-downloaded binary;
 * results are never stored here (in-memory only).
 */
import { join } from "node:path";
import { tmpdir } from "node:os";
import { cli } from "../../../shared/args";

const args = cli({
    "speedtest-dir": {
        type: "string",
        env: "SPEEDTEST_DIR",
        default: join(tmpdir(), "librespeed"),
    },
    "speedtest-cli": {
        type: "string",
        env: "LIBRESPEED_CLI_PATH",
        default: "",
    },
}).parseSync();

/** Where servers.json + the downloaded binary live. */
export const SPEEDTEST_DIR = args["speedtest-dir"];

/**
 * The librespeed-cli binary: a path, or a name resolved on PATH. Absent →
 * PATH lookup, then the auto-downloaded copy in SPEEDTEST_DIR.
 */
export const SPEEDTEST_CLI = args["speedtest-cli"];
