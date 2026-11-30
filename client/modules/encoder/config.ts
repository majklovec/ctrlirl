/* CLI arguments of the encoder module (env fallbacks as before). */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cli } from "../../../shared/args";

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

// An empty value (e.g. `ENCODER_BIN=` from compose) also selects the default.
export const ENCODER_BIN = args.encoder || "ctrlirl-coder";
export const PIPELINES_DIR = args.pipelines;
export const ENCODER_CONF =
    args["encoder-conf"] || join(tmpdir(), "ctrlirl-coder.toml");
/** ctrlirl-coder's HTTP API (SRTLA telemetry at `/srtla`); "" disables it. */
export const CODER_API = args["coder-api"];
