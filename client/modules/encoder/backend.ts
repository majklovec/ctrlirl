/*
 * Encoder module: ctrlirl-coder management — the encoder process
 * (./encoder), pipeline and audio-source discovery (./sources), pipeline files
 * and GitHub pipeline repositories (./pipelines, ./pipeline-repos), and native
 * SRT / SRTLA streaming. The bonded output uses the network module's uplinks.
 *
 * Persisted sections: `encoder` (last used config), `ceracoder`,
 * `pipelineRepositories`. Live process state is module-local.
 */

import { cli, integer } from "../../../shared/args";
import type {
    BackendModule,
    Emit,
    ModuleStartContext,
    Params,
} from "../../../shared/contracts/backend_module";
import type { Uplinks } from "../../../shared/contracts/module_capabilities";
import { t } from "../../../shared/i18n";
import {
    ApiError,
    oneOf,
    optionalInt,
    requireHost,
} from "../../../shared/params";
import { SRTLA_MODES, srtlaStatsSummary } from "../../../shared/srtla";
import { errorMessage } from "../../../shared/util";
import type { Role } from "../../../shared/validate";
import type { ModuleCore } from "../../backend/module_core";
import { CODER_API } from "./config";
import { bindCore, core, data } from "./core";
import { type CoderSrtla, coderConfig, encoder } from "./encoder";
import log from "./log";
import { parseBitrates, parseEncoderConfig } from "./params";
import { pipelineMethod, repositories } from "./pipeline_rpc";
import { listAudioSources, listPipelines } from "./sources";
import { SrtlaStatsPoller } from "./srtla_stats";
import {
    BITRATE_KBPS,
    type EncoderConfig,
    type SrtlaConfig,
    type SrtlaMode,
    type SrtlaOptions,
    type SrtlaOptionsResult,
    type SrtlaState,
    type SrtlaTarget,
} from "./types";

/** Map a start failure to a status code: conflicts 409, bad pipeline / audio 400, else 500. */
async function startChecked<T>(start: () => Promise<T>): Promise<T> {
    try {
        return await start();
    } catch (e: unknown) {
        const msg = errorMessage(e);
        throw new ApiError(
            msg,
            /already/.test(msg) ? 409 : /pipeline|audio/i.test(msg) ? 400 : 500,
        );
    }
}

/**
 * Receiver destination for the encoder's outbound leg. The request's `remoteHost`
 * / `remotePort` win (so the UI can aim at a final destination directly);
 * otherwise the `ENCODER_DESTINATION_HOST` / `ENCODER_DESTINATION_PORT` env vars
 * apply, defaulting to the relay on UDP 6000.
 */
function encoderDestination(p: Params): {
    remoteHost: string;
    remotePort: string;
} {
    const defaults = cli({
        "encoder-destination-host": {
            type: "string",
            env: "ENCODER_DESTINATION_HOST",
            default: "relay",
        },
        "encoder-destination-port": {
            type: "number",
            env: "ENCODER_DESTINATION_PORT",
            default: 6000,
            coerce: integer(1, 65535),
        },
    }).parseSync();
    const hostParam =
        typeof p.remoteHost === "string" ? p.remoteHost.trim() : "";
    const host = hostParam || defaults["encoder-destination-host"];
    const remotePort = String(
        optionalInt(
            p,
            "remotePort",
            defaults["encoder-destination-port"],
            1,
            65535,
        ),
    );
    requireHost({ remoteHost: host }, "remoteHost"); // validate host shape
    return { remoteHost: host, remotePort };
}

// ----------------------------------------------------------------------
// SRTLA streaming: ctrlirl-coder's own SRTLA sink over the bonded uplinks
// ----------------------------------------------------------------------

/**
 * The network module's bonded uplinks file + change hook. Resolved lazily —
 * `stream.start` must work even when the module's `start` never ran (disabled
 * slice), so the capability is fetched on first use, not only at start.
 */
let uplinks: Uplinks | undefined;
const uplinksImpl = (): Uplinks =>
    (uplinks ??= core.requireCapability<Uplinks>("network.uplinks"));
/** Unregister the uplinks-change handler on stop. */
let uplinksUnsub: (() => void) | undefined;
/** Unregister the stats listeners on stop. */
let statsUnsub: (() => void)[] = [];
/** Push channel, available from start on. */
let emit: Emit | undefined;

/** ctrlirl-coder's per-link SRTLA telemetry. */
const stats = new SrtlaStatsPoller();
/** Live leg state: target, start time, SIGHUP reloads. */
let leg: SrtlaState = { running: false };

/** The leg's persisted section (`state.data.stream`). */
const streamConfig = (): SrtlaConfig | undefined => data().stream;
const streamMode = (): SrtlaMode => streamConfig()?.mode ?? "enhanced";
/** Scheduler options of the persisted stream config. */
const streamOptions = (): SrtlaOptions | undefined =>
    streamConfig() ? { mode: streamMode() } : undefined;

const srtlaState = (): SrtlaState =>
    encoder().status().running ? leg : { running: false };

/** The bonded source IPs (one per line of the network module's uplinks file). */
async function uplinkIps(): Promise<string[]> {
    const text = await Bun.file(uplinksImpl().file())
        .text()
        .catch(() => "");
    return text
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("#"));
}

const sinkSettings = async (): Promise<CoderSrtla> => ({
    uplinkIps: await uplinkIps(),
    mode: streamMode(),
});

/** Re-read uplinks + scheduler into the running encoder (SIGHUP); false when not streaming. */
async function reloadSrtla(): Promise<boolean> {
    if (!srtlaState().running) return false;
    const applied = await encoder().reconfigure(await sinkSettings());
    if (applied) {
        leg = {
            ...leg,
            lastReloadAt: Date.now(),
            reloadCount: (leg.reloadCount ?? 0) + 1,
        };
        core.notifyStateChange();
    }
    return applied;
}

/** Persist + apply scheduler options; `applied` is false when they only take effect on the next start. */
async function setStreamOptions(
    opts: SrtlaOptions,
): Promise<SrtlaOptionsResult> {
    const s = streamConfig();
    if (s) {
        data().stream = { ...s, mode: opts.mode ?? s.mode };
        await core.saveState();
    }
    const applied = await reloadSrtla();
    return { options: streamOptions() ?? {}, applied };
}

/** Start ctrlirl-coder with its native SRT or bonded SRTLA output. */
async function startStream(
    target: SrtlaTarget,
    cfg: EncoderConfig,
): Promise<void> {
    if (encoder().status().running) throw new Error("already streaming");
    // Legacy configs point at the old local srtla_send (127.0.0.1:9000).
    cfg = { ...cfg, host: target.remoteHost, port: target.remotePort };
    // Keep the requested config even when validation fails, so the UI can restore it.
    data().encoder = cfg;
    data().stream = {
        mode: streamMode(),
        remoteHost: target.remoteHost,
        remotePort: target.remotePort,
    };
    delete data().streamTarget;
    await core.saveState();
    await encoder().validate(cfg);

    const bonded = cfg.sink !== "srt";
    if (bonded) await uplinksImpl().ensure();
    await encoder().start(
        cfg,
        bonded
            ? await sinkSettings()
            : { uplinkIps: [], mode: streamMode() },
    );
    leg = bonded
        ? {
              running: true,
              remoteHost: target.remoteHost,
              remotePort: target.remotePort,
              startedAt: Date.now(),
              reloadCount: 0,
          }
        : { running: false };
    stats.start(bonded ? CODER_API : undefined);
}

async function stopStream(): Promise<void> {
    stats.stop();
    await encoder().stop();
    leg = { running: false };
}

const streamView = () => ({
    srtla: srtlaState(),
    encoder: encoder().status(),
});

// ----------------------------------------------------------------------
// RPC
// ----------------------------------------------------------------------

async function dispatch(method: string, p: Params): Promise<unknown> {
    switch (method) {
        case "encoder.status":
            return { encoder: encoder().status() };
        case "encoder.stop":
            core.cancelAutostart();
            await stopStream();
            return { encoder: encoder().status() };
        case "encoder.bitrate": {
            if (p.minBitrate === undefined && p.maxBitrate === undefined)
                throw new ApiError("maxBitrate or minBitrate is required");
            const { minBitrate, maxBitrate } = parseBitrates(p, true);
            return {
                encoder: await encoder().setBitrate(minBitrate, maxBitrate),
            };
        }
        case "ceracoder.set": {
            try {
                return { ceracoder: await encoder().update(p) };
            } catch (e: unknown) {
                throw new ApiError(errorMessage(e));
            }
        }
        case "stream.start": {
            core.cancelAutostart();
            const { remoteHost, remotePort } = encoderDestination(p);
            const cfg = parseEncoderConfig(p, remoteHost, remotePort);
            await startChecked(() =>
                startStream({ remoteHost, remotePort }, cfg),
            );
            return streamView();
        }
        case "stream.stop":
            core.cancelAutostart();
            await stopStream();
            return streamView();
        case "stream.stats": {
            // Latest retained frame, if any (the live source is the pushed
            // `stream.stats` event; see `events`).
            return stats.latest();
        }
        case "stream.options": {
            const opts: SrtlaOptions = {};
            if (p.mode !== undefined)
                opts.mode = oneOf(p.mode, "mode", SRTLA_MODES);
            return setStreamOptions(opts);
        }
        case "stream.reload":
            return { reloaded: await reloadSrtla() };
        default:
            return pipelineMethod(method, p);
    }
}

// ----------------------------------------------------------------------
// Registration
// ----------------------------------------------------------------------

const encoderModule: BackendModule<ModuleCore> = {
    kind: "device",
    id: "encoder",
    title: "Encoder",
    secretFields: [],
    /** ctrlirl-coder bonds over the network module's uplinks file. */
    dependencies: ["network"],
    methods: [
        "encoder.status",
        "encoder.stop",
        "encoder.bitrate",
        "ceracoder.set",
        "stream.start",
        "stream.stop",
        "stream.stats",
        "stream.options",
        "stream.reload",
        "pipelines.list",
        "pipelines.get",
        "pipelines.create",
        "pipelines.update",
        "pipelines.delete",
        "pipelines.repositories.add",
        "pipelines.repositories.remove",
        "pipelines.repositories.update",
        "pipelines.repositories.updateAll",
    ],
    events: ["stream.stats"],
    log,
    bind: bindCore,
    async start(ctx: ModuleStartContext<ModuleCore>) {
        bindCore(ctx.core);
        emit = ctx.emit;
        // One-shot legacy `streamTarget` adoption; options default like the relay.
        const section = data();
        // The legacy encoder read its minimum from the tuning section, not the stream.
        const savedMinimum = section.ceracoder?.minBitrate;
        if (
            section.encoder &&
            savedMinimum !== undefined &&
            Number.isInteger(savedMinimum) &&
            savedMinimum >= BITRATE_KBPS.min &&
            savedMinimum <= (section.encoder.maxBitrate ?? BITRATE_KBPS.max)
        ) {
            section.encoder.minBitrate = savedMinimum;
        }
        if (section.streamTarget && !section.stream) {
            core.logEvent(
                "info",
                "SRTLA",
                t("log.legacy_target", {
                    remoteHost: section.streamTarget.remoteHost,
                    remotePort: section.streamTarget.remotePort,
                }),
            );
            section.stream = {
                mode: "enhanced",
                remoteHost: section.streamTarget.remoteHost,
                remotePort: section.streamTarget.remotePort,
            };
        }
        // 1 Hz per-link stats → client; telemetry reachability invalidates status.
        for (const unsub of statsUnsub) unsub();
        statsUnsub = [
            stats.onStats((ev) =>
                emit?.("stream.stats", ev, {
                    throttle: true,
                    retain: !!ev.stats,
                    summary: srtlaStatsSummary(ev),
                }),
            ),
            stats.onChange(() => core.notifyStateChange()),
        ];
        // Reload the encoder's SRTLA sink whenever the network module rewrites the uplinks file.
        uplinksUnsub?.();
        uplinksUnsub = uplinksImpl().onChanged(async () => {
            if (await reloadSrtla())
                console.log("Uplinks changed — SRTLA uplinks reloaded");
        });
    },
    stop: async () => {
        uplinksUnsub?.();
        uplinksUnsub = undefined;
        for (const unsub of statsUnsub) unsub();
        statsUnsub = [];
        await stopStream();
    },
    dispatch,

    /** Autostart: the last encoder config and its selected output transport. */
    async resume() {
        const cfg = data().encoder;
        const stream = data().stream;
        if (!cfg || !stream) return false;
        if (!encoder().status().running)
            await startStream(
                {
                    remoteHost: stream.remoteHost,
                    remotePort: stream.remotePort,
                },
                cfg,
            );
        return true;
    },

    async status() {
        const state = encoder().status();
        return {
            state: {
                encoder: state,
                srtla: srtlaState(),
                stream: data().stream,
                streamOptions: streamOptions() ?? {},
            },
            srtlaControl: stats.state(),
            audioSources: await listAudioSources(),
            encoderName: "ctrlirl-coder",
            ceracoder: coderConfig(),
            summary: { encoder: state, maxBitrate: state.config?.maxBitrate },
        };
    },
    settings: () => ({ pipelineRepositories: repositories() }),
    async setupInfo() {
        return {
            pipelines: await listPipelines(),
            audioSources: await listAudioSources(),
        };
    },
    /** Setup wizard (encoder): the transport and receiver destination.
     * The core only invokes `setup` for a role that runs this module. */
    async setup(p: Params, role: Role) {
        const { remoteHost, remotePort } = encoderDestination(p);
        const cfg = parseEncoderConfig(p, remoteHost, remotePort);
        return () => {
            data().encoder = cfg;
            data().stream = {
                // The wizard predates scheduler options; keep any configured values.
                mode: data().stream?.mode ?? "enhanced",
                remoteHost,
                remotePort,
            };
            delete data().streamTarget;
        };
    },

    pages: [
        { match: /^\/pipelines\/(new|edit\/[^/]+)\/?$/, page: "pipelineedit" },
    ],
    dashboardWidgets: [{ type: "encoder", defaultSize: { w: 6, h: 5 } }],
    dashboardActions: [
        {
            id: "stop",
            label: "act.encoder.stop",
            icon: "⏹",
            method: "encoder.stop",
            confirm: true,
        },
        {
            id: "bitrate-low",
            label: "act.encoder.bitrate_low",
            icon: "▽",
            method: "encoder.bitrate",
            params: { maxBitrate: 1500 },
        },
        {
            id: "bitrate-high",
            label: "act.encoder.bitrate_high",
            icon: "△",
            method: "encoder.bitrate",
            params: { maxBitrate: 6000 },
        },
        // The SRTLA start: encoder (bonded SRTLA sink) → relay (or direct destination).
        // Destination defaults to relay:6000 (ENCODER_DESTINATION_* env).
        {
            id: "start",
            label: "act.encoder.start",
            icon: "▶",
            method: "stream.start",
        },
        // Stop the bonded stream (encoder + its SRTLA sink) in one go.
        {
            id: "stream-stop",
            label: "act.encoder.stream_stop",
            icon: "⏹",
            method: "stream.stop",
            confirm: true,
        },
        {
            id: "srtla-reload",
            label: "act.encoder.reload",
            icon: "↻",
            method: "stream.reload",
        },
    ],
    services: { consumes: ["network.uplinks"] },
};

export default encoderModule;
