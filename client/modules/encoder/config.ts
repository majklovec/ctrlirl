/* CLI arguments of the encoder module (env fallbacks as before). */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { argEnv } from "../../../shared/args";

const TMP = tmpdir();

export const ENCODER_BIN =
    argEnv("--encoder", "ENCODER_BIN") || "ctrlirl-coder";
export const PIPELINES_DIR = argEnv(
    "--pipelines",
    "PIPELINES_DIR",
    "./pipeline",
);
export const ENCODER_CONF =
    argEnv("--encoder-conf", "ENCODER_CONF") ||
    join(TMP, "ctrlirl-coder.toml");
/** ctrlirl-coder's HTTP API (SRTLA telemetry at `/srtla`); "" disables it. */
export const CODER_API = argEnv(
    "--coder-api",
    "CTRLIRL_CODER_API",
    "127.0.0.1:8899",
);
