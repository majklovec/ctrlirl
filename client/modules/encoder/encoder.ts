/*
 * Supervise ctrlirl-coder, which encodes and sends direct SRT or SRTLA over
 * bonded uplinks itself; SIGHUP applies live bitrate, uplink and scheduler
 * changes.
 * The last used config is persisted (`data().encoder`); the live process
 * state (running flag, pid, restarts, last error) is module-local.
 */
import { basename } from "node:path";
import { t } from "../../../shared/i18n";
import { sectionLogger } from "../../../shared/logger";
import type { SrtlaMode } from "../../../shared/srtla";
import { errorMessage, readLines } from "../../../shared/util";
import { CODER_API, ENCODER_BIN, ENCODER_CONF } from "./config";
import { core, data } from "./core";
import { preparePipeline, resolvePipeline } from "./sources";
import {
    BITRATE_KBPS,
    type CeraBalancer,
    type CeraConfig,
    type EncoderConfig,
    type EncoderState,
} from "./types";

const log = sectionLogger("encoder");

const RESTART_DELAY_MS = 2_000;
const STOP_TIMEOUT_MS = 5_000;
// The encoder logs a lot; keep the last line that looks like a problem for the UI
const ERROR_LINE = /error|fail|stall|unable|cannot|could not/i;

const SLOG_LEVEL = /^(?:time=\S+ )?level=(\w+)(?:[+-]\d+)?(?: |$)/;
const SLOG_ESCAPES: Record<string, string> = {
    a: "\x07",
    b: "\b",
    f: "\f",
    n: "\n",
    r: "\r",
    t: "\t",
    v: "\v",
    '"': '"',
    "\\": "\\",
};

function decodeSlogValue(value: string): string {
    if (!value.startsWith('"')) {
        return value;
    }
    // Go's TextHandler uses strconv.Quote, which also emits escapes like \x1b.
    return value.slice(1, -1).replace(
        /\\(?:[abfnrtv"\\]|x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8})/g,
        (sequence) => {
            const char = SLOG_ESCAPES[sequence[1]];
            if (char !== undefined) {
                return char;
            }
            const codePoint = Number.parseInt(sequence.slice(2), 16);
            return codePoint <= 0x10ffff
                ? String.fromCodePoint(codePoint)
                : sequence;
        },
    );
}

function coderLogMessage(line: string, start: number): string {
    const field =
        /([^=\s"]+|"(?:[^"\\]|\\.)*")=("(?:[^"\\]|\\.)*"|[^\s"]*)(?: |$)/y;
    field.lastIndex = start;
    let message = field.exec(line);
    const source = message?.[1] === "source" ? message[0].trimEnd() : undefined;
    if (source) {
        message = field.exec(line);
    }
    if (message?.[1] !== "msg") {
        return line;
    }
    const parts = [decodeSlogValue(message[2])];
    while (field.lastIndex < line.length) {
        const attr = field.exec(line);
        if (!attr) {
            return line;
        }
        if (source) {
            parts.push(source);
        }
        parts.push(
            attr[1] === "err" ? decodeSlogValue(attr[2]) : `${attr[1]}=${attr[2]}`,
        );
    }
    return parts.filter(Boolean).join(" ") || line;
}

/** The SRTLA sink settings that change while streaming (uplinks file, scheduler). */
export interface CoderSrtla {
    uplinkIps: string[];
    mode: SrtlaMode;
}

/** Live process state; the config half of `EncoderState` comes from `data().encoder`. */
let live: Omit<EncoderState, "config"> = { running: false };

class Encoder {
    protected readonly name: string;
    private readonly supervisor = new core.Supervisor(
        "Encoder",
        RESTART_DELAY_MS,
        (code) => this.onExit(code),
    );

    private srtla: CoderSrtla = { uplinkIps: [], mode: "enhanced" };

    constructor(protected readonly bin: string) {
        this.name = basename(bin);
    }

    private async writeConfig(cfg: EncoderConfig, tuning = coderConfig()) {
        if (core.config.DRY_RUN) {
            log.info(`[DRY-RUN] write ${ENCODER_CONF}`);
        } else {
            await core.writeFileAtomic(
                ENCODER_CONF,
                coderConfigText(cfg, tuning, this.srtla),
                0o600,
            );
        }
    }

    /** Make a running encoder re-read its config; false when no process got the signal. */
    private reload(): boolean {
        const pid = this.supervisor.running ? this.supervisor.pid : undefined;
        if (pid) process.kill(pid, "SIGHUP");
        return !!pid;
    }

    status(): EncoderState {
        const config = data().encoder;
        if (this.supervisor.wanted) return { ...live, config };
        return { running: false, config, lastError: live.lastError };
    }

    /** Validate pipeline and audio settings without starting anything. */
    async validate(cfg: EncoderConfig): Promise<void> {
        await preparePipeline(await resolvePipeline(cfg.pipeline), cfg, false);
    }

    async start(cfg: EncoderConfig, srtla: CoderSrtla): Promise<EncoderState> {
        if (this.supervisor.wanted)
            throw new Error("encoder is already running");
        if (cfg.sink !== "srt" && !srtla.uplinkIps.length)
            throw new Error(
                "no SRTLA uplinks: select at least one network interface for bonding",
            );
        this.srtla = srtla;
        // Keep the complete draft configuration even when validation or process
        // startup fails, so the UI can restore it on the next attempt.
        data().encoder = cfg;
        if (cfg.minBitrate !== undefined) {
            data().ceracoder = { ...coderConfig(), minBitrate: cfg.minBitrate };
        }
        live = { running: false };
        await core.saveState();
        const pipeline = await preparePipeline(
            await resolvePipeline(cfg.pipeline),
            cfg,
        );
        log.info(`Pipeline ${cfg.pipeline}:\n${pipeline.content}`);
        await this.writeConfig(cfg);

        const args = [
            "--config",
            ENCODER_CONF,
            "--pipeline",
            pipeline.path,
            "--av-delay-ms",
            String(cfg.delay ?? 0),
            ...(pipeline.managesBitrate ? [] : ["--unmanaged-bitrate"]),
            ...(CODER_API ? ["--api-addr", CODER_API] : []),
        ];

        live = { running: true, startedAt: Date.now(), restarts: 0 };
        if (core.config.DRY_RUN) {
            log.info(`[DRY-RUN] ${this.bin} ${args.join(" ")}`);
            this.supervisor.markWanted();
        } else {
            try {
                await this.supervisor.start(() => this.spawn(args));
            } catch (err: unknown) {
                const msg = `Cannot start ${this.bin}: ${errorMessage(err)}`;
                live = { running: false, lastError: msg };
                await core.saveState();
                throw new Error(msg);
            }
        }
        await core.saveState();
        return this.status();
    }

    async stop(): Promise<void> {
        await this.supervisor.stop(STOP_TIMEOUT_MS);
        live = { running: false };
        await core.saveState();
    }

    /**
     * Apply new uplinks / scheduler mode to the running sink (SIGHUP). An
     * empty uplink list is rejected by ctrlirl-coder's reload, which keeps the
     * previous uplinks. Returns false when the encoder is not running.
     */
    async reconfigure(srtla: CoderSrtla): Promise<boolean> {
        this.srtla = srtla;
        const cfg = data().encoder;
        if (!this.supervisor.wanted || !cfg || cfg.sink === "srt") return false;
        await this.writeConfig(cfg);
        return this.reload();
    }

    /** Change the min / max bitrate; the encoder re-reads its settings on SIGHUP. */
    async setBitrate(minKbps: number, maxKbps: number): Promise<EncoderState> {
        const cfg = data().encoder;
        const tuning = { ...coderConfig(), minBitrate: minKbps };
        if (cfg) {
            const next = { ...cfg, minBitrate: minKbps, maxBitrate: maxKbps };
            await this.writeConfig(next, tuning);
            data().encoder = next;
        }
        data().ceracoder = tuning;
        this.reload();
        await core.saveState();
        return this.status();
    }

    async update(partial: unknown): Promise<CeraConfig> {
        const next = mergeCeraConfig(coderConfig(), partial);
        const cfg = data().encoder;
        if (cfg) {
            if (next.minBitrate > (cfg.maxBitrate ?? BITRATE_KBPS.max)) {
                throw new Error("minBitrate must not exceed maxBitrate");
            }
            const updated = { ...cfg, minBitrate: next.minBitrate };
            await this.writeConfig(updated, next);
            data().encoder = updated;
        }
        data().ceracoder = next;
        this.reload();
        await core.saveState();
        return next;
    }

    private spawn(args: string[]): Bun.Subprocess {
        log.info(`Starting ${this.bin} ${args.join(" ")}`);
        const proc = Bun.spawn([this.bin, ...args], {
            stdin: "ignore",
            stdout: "inherit",
            stderr: "pipe",
        });
        live.pid = proc.pid;
        // Surface the noisy stderr in the console and keep the last problem line for the UI
        void this.pumpStderr(proc.stderr).catch(() => {});
        return proc;
    }

    private async pumpStderr(stream: ReadableStream<Uint8Array>): Promise<void> {
        for await (const raw of readLines(stream)) {
            const line = raw.replace(/^\[ctrlirl-coder\] /, "");
            const header = SLOG_LEVEL.exec(line);
            const level = header?.[1].toUpperCase();
            const message = header ? coderLogMessage(line, header[0].length) : line;
            const severity =
                level === "DEBUG" || level === "TRACE" ? "debug" :
                level === "INFO" ? "info" :
                level === "WARN" ? "warn" : "error";
            if (
                (severity === "warn" || severity === "error") &&
                (level === "ERROR" || ERROR_LINE.test(message))
            ) {
                if (severity === "error") {
                    live.lastError = message;
                }
                // The event log also writes to the process log.
                core.logEvent(severity, "Encoder", message);
                core.notifyStateChange();
            } else {
                log[severity](`[${this.name}] ${message}`);
            }
        }
    }

    /**
     * The encoder exits on SRT / capture failures; keep retrying like belaUI does.
     * The supervisor re-runs the full start sequence against the same target.
     */
    private onExit(code: number | null): void {
        live.pid = undefined;
        if (!this.supervisor.wanted) return;
        core.logEvent(
            "warn",
            "Encoder",
            t("log.encoder_exited", { code, delay: RESTART_DELAY_MS / 1000 }),
        );
        live.restarts = (live.restarts ?? 0) + 1;
        live.lastError ??= `${this.name} exited with code ${code}`;
        core.notifyStateChange();
        log.warn(
            `${this.name} exited with code ${code}; restarting in ${RESTART_DELAY_MS / 1000}s`,
        );
        this.supervisor.scheduleRestart();
    }
}

// ----------------------------------------------------------------------
// Bitrate tuning and config file
// ----------------------------------------------------------------------
const CERA_BALANCERS = ["adaptive", "fixed", "aimd"] as const;

const DEFAULT_CERA_CONFIG: CeraConfig = {
    balancer: "adaptive",
    minBitrate: 500,
    adaptive: {
        incrStep: 30,
        decrStep: 100,
        incrInterval: 500,
        decrInterval: 200,
    },
    aimd: {
        incrStep: 50,
        decrMult: 0.75,
        incrInterval: 500,
        decrInterval: 200,
    },
};

type Range = readonly [min: number, max: number];
const STEP: Range = [1, 10_000];
const INTERVAL: Range = [10, 60_000];
/** Integer bounds per tuning field; `null` marks aimd.decrMult, a fraction in (0, 1). */
const TUNING_RANGES = {
    adaptive: {
        incrStep: STEP,
        decrStep: STEP,
        incrInterval: INTERVAL,
        decrInterval: INTERVAL,
    },
    aimd: {
        incrStep: STEP,
        decrMult: null,
        incrInterval: INTERVAL,
        decrInterval: INTERVAL,
    },
} as const;

function intInRange(value: unknown, key: string, [min, max]: Range): number {
    const n = Number(value);
    if (!Number.isInteger(n) || n < min || n > max) {
        throw new Error(`${key} must be an integer between ${min} and ${max}`);
    }
    return n;
}

/**
 * Validate and merge a partial update (as sent by the UI) over the current
 * settings; returns the complete new config. Throws on invalid values.
 */
function mergeCeraConfig(current: CeraConfig, partial: unknown): CeraConfig {
    const p = (partial && typeof partial === "object" ? partial : {}) as Record<
        string,
        unknown
    >;
    if (
        p.balancer != null &&
        !CERA_BALANCERS.includes(p.balancer as CeraBalancer)
    ) {
        throw new Error(`Invalid balancer: ${String(p.balancer)}`);
    }
    const merged: CeraConfig = {
        balancer: (p.balancer as CeraBalancer | undefined) ?? current.balancer,
        minBitrate:
            p.minBitrate == null
                ? current.minBitrate
                : intInRange(p.minBitrate, "minBitrate", [
                      BITRATE_KBPS.min,
                      BITRATE_KBPS.max,
                  ]),
        adaptive: { ...current.adaptive },
        aimd: { ...current.aimd },
    };

    for (const group of ["adaptive", "aimd"] as const) {
        const update = p[group];
        if (update == null) continue;
        if (typeof update !== "object")
            throw new Error(`${group} must be an object`);
        const target = merged[group] as unknown as Record<string, number>;
        for (const [key, range] of Object.entries(TUNING_RANGES[group])) {
            const value = (update as Record<string, unknown>)[key];
            const name = `${group}.${key}`;
            if (range) {
                if (value !== undefined)
                    target[key] = intInRange(value, name, range);
                continue;
            }
            const n = value === undefined ? target[key] : Number(value);
            if (!Number.isFinite(n) || n <= 0 || n >= 1) {
                throw new Error(
                    `${name} must be a number between 0 and 1 (exclusive)`,
                );
            }
            target[key] = n;
        }
    }
    return merged;
}

/** Match ctrlirl-coder's native sink and SRT/SRTLA destination tables. */
function coderConfigText(
    stream: EncoderConfig,
    cfg: CeraConfig,
    srtla: CoderSrtla,
): string {
    const section = (
        name: string,
        values: Record<string, number | string | boolean | string[]>,
    ) => [
        `[${name}]`,
        ...Object.entries(values).map(
            ([k, v]) =>
                `${k} = ${JSON.stringify(v).replaceAll("\x7f", "\\u007f")}`,
        ),
        "",
    ];
    // Fixed key order (the persisted config sorts keys alphabetically)
    const tuning = (group: "adaptive" | "aimd") =>
        Object.fromEntries(
            Object.keys(TUNING_RANGES[group]).map((k) => [
                k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`),
                (cfg[group] as unknown as Record<string, number>)[k],
            ]),
        );
    return [
        "# Generated by ctrlirl — do not hand-edit (use the control UI)",
        `sink = ${JSON.stringify(stream.sink ?? "srtla")}`,
        "",
        ...section("general", {
            min_bitrate: stream.minBitrate ?? cfg.minBitrate,
            max_bitrate: stream.maxBitrate ?? BITRATE_KBPS.max,
            balancer: cfg.balancer,
        }),
        ...section("srt", {
            ...(stream.sink === "srt"
                ? {
                      uri: `srt://${stream.host.includes(":") && !stream.host.startsWith("[") ? `[${stream.host}]` : stream.host}:${stream.port}`,
                  }
                : {}),
            latency: stream.latency,
            ...(stream.streamid ? { streamid: stream.streamid } : {}),
        }),
        ...(stream.sink === "srt"
            ? []
            : section("srtla", {
                  receiver_host: stream.host,
                  receiver_port: Number(stream.port),
                  uplink_ips: srtla.uplinkIps,
                  mode: srtla.mode,
              })),
        ...section("overlay", { enabled: stream.bitrateOverlay ?? false }),
        ...section("adaptive", tuning("adaptive")),
        ...section("aimd", tuning("aimd")),
    ].join("\n");
}

/** Keep the legacy state key so existing devices retain their tuning. */
export const coderConfig = (): CeraConfig =>
    data().ceracoder ?? {
        ...DEFAULT_CERA_CONFIG,
        minBitrate:
            data().encoder?.minBitrate ?? DEFAULT_CERA_CONFIG.minBitrate,
    };

// ----------------------------------------------------------------------
// The device's encoder
// ----------------------------------------------------------------------
let instance: Encoder | null = null;

/**
 * The device's encoder, created lazily so the first access — from a method,
 * the status build or autostart — works without a separate startup call.
 * The core bag is bound at discovery, so this works even while the module is
 * disabled (it simply reports a stopped state).
 */
export function encoder(): Encoder {
    if (!instance) instance = new Encoder(ENCODER_BIN);
    return instance;
}

/** Stop the encoder if one was ever created (shutdown path). */
export async function stopEncoder(): Promise<void> {
    if (instance) await instance.stop();
}
