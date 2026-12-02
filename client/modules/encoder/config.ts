/* CLI arguments of the encoder module (env fallbacks as before). */
import { cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { cli } from "../../../shared/args";
import { sectionLogger } from "../../../shared/logger";
import { appBasePath } from "../../../shared/paths";
import { BUILTIN_PIPELINES } from "../../../shared/pipelines";

const log = sectionLogger("encoder");

const args = cli({
    encoder: { type: "string", env: "ENCODER_BIN", default: "" },
    pipelines: { type: "string", env: "PIPELINES_DIR", default: "" },
    "encoder-conf": { type: "string", env: "ENCODER_CONF", default: "" },
    "coder-api": {
        type: "string",
        env: "CTRLIRL_CODER_API",
        default: "127.0.0.1:8899",
    },
}).parseSync();

/**
 * The default pipelines directory (`$XDG_CONFIG_HOME/ctrlirl`, or
 * `~/.config/ctrlirl` when that variable is unset). Created and seeded with
 * the built-in pipelines on first run; an explicit `--pipelines` /
 * `PIPELINES_DIR` overrides it.
 */
export const DEFAULT_PIPELINES_DIR = join(
    process.env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config"),
    "ctrlirl",
);

/**
 * Seed the config dir with the built-in pipelines — from the tree shipped
 * beside the build (the repo's `pipeline/` in dev, `app/pipeline/` in the
 * deploy bundle), or, for a bare compiled binary that carries no such tree,
 * from the copy embedded in the binary (`shared/pipelines`). Existing
 * entries are left untouched, so later runs and upgrades only add pipelines
 * the user doesn't have yet.
 */
function seedDefaultPipelines(dir: string): void {
    const source = appBasePath("pipeline");
    const fromDisk = existsSync(source);
    let seeded = 0;
    if (fromDisk) {
        for (const entry of readdirSync(source)) {
            const dest = join(dir, entry);
            if (!existsSync(dest)) {
                cpSync(join(source, entry), dest, { recursive: true });
                seeded++;
            }
        }
    } else {
        for (const [rel, content] of Object.entries(BUILTIN_PIPELINES)) {
            const dest = join(dir, rel);
            if (!existsSync(dest)) {
                mkdirSync(dirname(dest), { recursive: true });
                writeFileSync(dest, content);
                seeded++;
            }
        }
    }
    // debug: stdout must stay clean for subprocess consumers (tests).
    log.debug(
        `Pipelines dir ${dir}${
            seeded
                ? fromDisk
                    ? `: seeded ${seeded} pipeline group(s) from the tree beside the build`
                    : `: seeded ${seeded} pipeline(s) from the binary`
                : ""
        }`,
    );
}

/**
 * Pipelines dir resolution: as-is when absolute, and for relative paths
 * prefer the CWD copy (dev runs from the repo root), falling back to the
 * copy shipped beside the binary (deploy bundles, any other CWD). The
 * default (unset) is `DEFAULT_PIPELINES_DIR`, seeded on first run.
 */
function resolvePipelinesDir(configured: string): string {
    if (configured && isAbsolute(configured)) return configured;
    if (configured) {
        const cwdPath = join(process.cwd(), configured);
        return existsSync(cwdPath) ? cwdPath : appBasePath(configured);
    }
    if (!existsSync(DEFAULT_PIPELINES_DIR)) {
        mkdirSync(DEFAULT_PIPELINES_DIR, { recursive: true });
    }
    seedDefaultPipelines(DEFAULT_PIPELINES_DIR);
    return DEFAULT_PIPELINES_DIR;
}

// An empty value (e.g. `ENCODER_BIN=` from compose) also selects the default.
export const ENCODER_BIN = args.encoder || "ctrlirl-coder";
export const PIPELINES_DIR = resolvePipelinesDir(args.pipelines);
export const ENCODER_CONF =
    args["encoder-conf"] || join(tmpdir(), "ctrlirl-coder.toml");
/** ctrlirl-coder's HTTP API (SRTLA telemetry at `/srtla`); "" disables it. */
export const CODER_API = args["coder-api"];
