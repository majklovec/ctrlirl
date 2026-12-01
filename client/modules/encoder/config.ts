/* CLI arguments of the encoder module (env fallbacks as before). */
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { cli } from "../../../shared/args";
import { appBasePath } from "../../../shared/paths";

const args = cli({
    encoder: { type: "string", env: "ENCODER_BIN", default: "" },
    pipelines: { type: "string", env: "PIPELINES_DIR", default: "./pipeline" },
    "encoder-conf": { type: "string", env: "ENCODER_CONF", default: "" },
    "coder-api": {
        type: "string",
        env: "CTRLIRL_CODER_API",
        default: "127.0.0.1:8899",
    },
}).parseSync();

/**
 * Pipelines dir resolution: as-is when absolute, and for relative paths
 * prefer the CWD copy (dev runs from the repo root), falling back to the
 * copy shipped beside the binary (deploy bundles, any other CWD).
 */
function resolvePipelinesDir(configured: string): string {
    if (isAbsolute(configured)) return configured;
    const cwdPath = join(process.cwd(), configured);
    return existsSync(cwdPath) ? cwdPath : appBasePath(configured);
}

// An empty value (e.g. `ENCODER_BIN=` from compose) also selects the default.
export const ENCODER_BIN = args.encoder || "ctrlirl-coder";
export const PIPELINES_DIR = resolvePipelinesDir(args.pipelines);
export const ENCODER_CONF =
    args["encoder-conf"] || join(tmpdir(), "ctrlirl-coder.toml");
/** ctrlirl-coder's HTTP API (SRTLA telemetry at `/srtla`); "" disables it. */
export const CODER_API = args["coder-api"];
