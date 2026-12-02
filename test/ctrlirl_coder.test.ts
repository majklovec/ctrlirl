import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FAKE_CODER = `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
const args = Bun.argv.slice(2);
const record = (value) => appendFileSync(process.env.TEST_ENCODER_EVENTS, JSON.stringify(value) + "\\n");
process.on("SIGHUP", () => record(Bun.TOML.parse(readFileSync(args[1], "utf8"))));
const api = args[args.indexOf("--api-addr") + 1];
if (args.includes("--api-addr")) {
    const [hostname, port] = api.split(":");
    Bun.serve({
        hostname,
        port: Number(port),
        fetch: async (req) => {
            const url = new URL(req.url);
            if (url.pathname === "/srtla") {
                return Response.json({
                    mode: "enhanced", active_conns: 1, has_connected: true, failover: false,
                    uplinks: [
                        { id: 1, ip: "10.0.0.2", rtt_ms: 42, in_flight: 3, window: 20, weight: 0.8,
                          established: true, timed_out: false, nak_burst: 2, last_activity_ms: 5, bitrate_bps: 125000 },
                        { id: 2, ip: "10.0.0.3", rtt_ms: 0, in_flight: 0, window: 1, weight: 0,
                          established: false, timed_out: true, nak_burst: 0, last_activity_ms: 0, bitrate_bps: 0 },
                    ],
                });
            }
            if (url.pathname === "/rpc" && req.method === "POST") {
                const body = JSON.parse(await req.text());
                const result = body.method === "system.version" ? "1.7.1-test" : "pong";
                return Response.json({ jsonrpc: "2.0", id: body.id, result });
            }
            return new Response("not found", { status: 404 });
        },
    });
}
record(args);
setInterval(() => {}, 1000);
`;

test("stream.start selects ctrlirl-coder's native sinks and reloads their settings", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ctrlirl-encoder-test-"));
    const binary = join(dir, "test-encoder");
    const uplinks = join(dir, "uplinks.txt");
    const apiPort = 20000 + Math.floor(Math.random() * 20000);
    try {
        await writeFile(
            join(dir, "audio_only"),
            "audiotestsrc ! appsink name=appsink",
        );
        await writeFile(uplinks, "10.0.0.2\n10.0.0.3\n");
        await writeFile(binary, FAKE_CODER, { mode: 0o755 });
        const driver = `
            import { writeFileAtomic } from "./client/backend/files";
            import { Supervisor } from "./client/backend/supervisor";
            import { data } from "./client/modules/encoder/core";
            import { coderConfig } from "./client/modules/encoder/encoder";
            import encoderModule from "./client/modules/encoder/backend";
            import { readFile, stat, writeFile } from "node:fs/promises";
            import assert from "node:assert/strict";

            const env = process.env;
            async function waitForEvents(count) {
                for (let i = 0; i < 100; ++i) {
                    const text = await readFile(env.TEST_ENCODER_EVENTS, "utf8")
                        .catch((err) => { if (err.code === "ENOENT") return ""; throw err; });
                    const lines = text.split("\\n").slice(0, -1);
                    if (lines.length >= count) return lines.map((line) => JSON.parse(line));
                    await Bun.sleep(20);
                }
                throw new Error("Missing encoder events: expected " + count);
            }

            let uplinksChanged;
            let ensureCount = 0;
            const uplinks = {
                file: () => env.TEST_UPLINKS,
                ensure: async () => { ensureCount++; },
                onChanged(handler) { uplinksChanged = handler; return () => { uplinksChanged = undefined; }; },
                add: async () => {}, remove: async () => {}, list: () => [],
            };
            const core = {
                config: { DRY_RUN: false }, state: { data: {} },
                writeFileAtomic, Supervisor, saveState: async () => {},
                notifyStateChange() {}, logEvent() {}, cancelAutostart() {},
                hasCapability: () => false,
                requireCapability: (name) => {
                    assert.equal(name, "network.uplinks");
                    return uplinks;
                },
            };
            const pushed = [];
            encoderModule.bind(core);
            const ctx = {
                core, config: {}, log() {},
                emit: (event, value, opts) => pushed.push({ event, value, opts }),
            };
            await encoderModule.start(ctx);
            data().ceracoder = { ...coderConfig(), balancer: "aimd", minBitrate: 700 };

            const streamid = '#!::r=foo"bar\\\\baz,m=publish';
            const config = Bun.file(env.ENCODER_CONF);
            try {
                await encoderModule.dispatch("stream.start", {
                    pipeline: "audio_only", remoteHost: "relay.example", remotePort: 6001,
                    maxBitrate: 2200, delay: -125, latency: 1600, streamid,
                    bitrateOverlay: true,
                });
                const [args] = await waitForEvents(1);
                assert.deepEqual(args, [
                    "--config", env.ENCODER_CONF, "--pipeline",
                    env.TMPDIR + "/ctrlirl-coder.pipeline", "--av-delay-ms",
                    "-125", "--unmanaged-bitrate", "--api-addr", env.CTRLIRL_CODER_API,
                ]);
                assert.equal((await stat(env.ENCODER_CONF)).mode & 0o777, 0o600);
                const initial = Bun.TOML.parse(await config.text());
                assert.equal(initial.sink, "srtla");
                assert.deepEqual(initial.general, { min_bitrate: 700, max_bitrate: 2200, balancer: "aimd" });
                assert.deepEqual(initial.srt, { latency: 1600, streamid });
                assert.deepEqual(initial.srtla, {
                    receiver_host: "relay.example", receiver_port: 6001,
                    uplink_ips: ["10.0.0.2", "10.0.0.3"], mode: "enhanced",
                });
                assert.deepEqual(initial.overlay, { enabled: true });
                const pid = (await encoderModule.status()).state.encoder.pid;

                await writeFile(env.TEST_UPLINKS, "10.0.0.4\\n");
                await uplinksChanged();
                const [, afterUplinks] = await waitForEvents(2);
                assert.deepEqual(afterUplinks.srtla.uplink_ips, ["10.0.0.4"]);
                assert.equal(afterUplinks.srt.streamid, streamid);

                const options = await encoderModule.dispatch("stream.options", { mode: "classic" });
                assert.deepEqual(options, { options: { mode: "classic" }, applied: true });
                const [, , afterMode] = await waitForEvents(3);
                assert.equal(afterMode.srtla.mode, "classic");

                await encoderModule.dispatch("encoder.bitrate", { minBitrate: 800, maxBitrate: 3600 });
                const [, , , afterBitrate] = await waitForEvents(4);
                assert.equal(afterBitrate.general.max_bitrate, 3600);
                assert.deepEqual(afterBitrate.srtla.uplink_ips, ["10.0.0.4"]);

                let frame;
                for (let i = 0; i < 100 && !frame; ++i) {
                    frame = pushed.find((p) => p.event === "stream.stats" && p.value.stats);
                    if (!frame) await Bun.sleep(50);
                }
                assert.ok(frame, "no stream.stats push");
                const { stats } = frame.value;
                assert.equal(stats.active_links, 1);
                assert.equal(stats.total_links, 2);
                assert.equal(stats.total_in_flight, 3);
                assert.deepEqual(stats.links[0], {
                    ip: "10.0.0.2", connected: true, timed_out: false,
                    bitrate_bytes_per_sec: 125000, rtt_ms: 42, rtt_min_ms: 42,
                    window: 20, in_flight: 3, nak_count: 2,
                });
                assert.equal(stats.links[1].timed_out, true);
                assert.deepEqual(frame.opts.summary, { bitrate: 125000, activeLinks: 1, totalLinks: 2 });
                assert.deepEqual(await encoderModule.dispatch("stream.stats", {}), frame.value);

                const status = await encoderModule.status();
                assert.equal(status.encoderVersion, "1.7.1-test");
                assert.deepEqual(status.srtlaControl, { supported: true, connected: true });
                assert.equal(status.state.srtla.running, true);
                assert.equal(status.state.srtla.reloadCount, 2); // uplinks + mode; bitrate is an encoder reload
                assert.equal(status.state.encoder.pid, pid);
            } finally {
                await encoderModule.stop();
            }

            await encoderModule.start(ctx);
            await writeFile(env.TEST_UPLINKS, "");
            await assert.rejects(
                encoderModule.dispatch("stream.start", { pipeline: "audio_only", remoteHost: "relay.example" }),
                /uplink/i,
            );
            const ensured = ensureCount;
            for (const [host, uri] of [
                ["destination.example", "srt://destination.example:9000"],
                ["2001:db8::1", "srt://[2001:db8::1]:9000"],
                ["[2001:db8::1]", "srt://[2001:db8::1]:9000"],
            ]) {
                const before = (await waitForEvents(4)).length;
                try {
                    const started = await encoderModule.dispatch("stream.start", {
                        pipeline: "audio_only", sink: "srt", remoteHost: host, remotePort: 9000,
                        latency: 1800, streamid,
                    });
                    await waitForEvents(before + 1);
                    const direct = Bun.TOML.parse(await config.text());
                    assert.equal(direct.sink, "srt");
                    assert.deepEqual(direct.srt, { uri, latency: 1800, streamid });
                    assert.equal(direct.srtla, undefined);
                    assert.equal(ensureCount, ensured, "direct SRT must not reconcile bonding");
                    assert.equal(started.encoder.running, true);
                    assert.equal(started.encoder.config.sink, "srt");
                    assert.equal(started.srtla.running, false);
                    assert.deepEqual((await encoderModule.status()).srtlaControl, { supported: false, connected: false });
                    assert.equal((await encoderModule.dispatch("stream.stats", {})).stats, null);

                    await uplinksChanged();
                    assert.deepEqual(await encoderModule.dispatch("stream.reload", {}), { reloaded: false });
                    assert.equal((await encoderModule.dispatch("stream.options", { mode: "enhanced" })).applied, false);
                    assert.equal((await waitForEvents(before + 1)).length, before + 1);

                    await encoderModule.dispatch("encoder.bitrate", { minBitrate: 800, maxBitrate: 4000 });
                    const events = await waitForEvents(before + 2);
                    assert.equal(events.at(-1).sink, "srt");
                    assert.equal(events.at(-1).srt.uri, uri);
                    assert.equal(events.at(-1).general.max_bitrate, 4000);
                } finally {
                    await encoderModule.dispatch("encoder.stop", {});
                }
            }
            try {
                const before = (await waitForEvents(4)).length;
                assert.equal(await encoderModule.resume(), true);
                await waitForEvents(before + 1);
                assert.equal(Bun.TOML.parse(await config.text()).sink, "srt");
                assert.equal(ensureCount, ensured);
            } finally {
                await encoderModule.stop();
            }
            await writeFile(env.TEST_UPLINKS, "10.0.0.2\\n");
            try {
                await encoderModule.dispatch("stream.start", {
                    pipeline: "audio_only", sink: "srtla", remoteHost: "relay.example", remotePort: 6001,
                });
                const bonded = Bun.TOML.parse(await config.text());
                assert.equal(bonded.sink, "srtla");
                assert.equal(bonded.srt.uri, undefined);
                assert.deepEqual(bonded.srtla.uplink_ips, ["10.0.0.2"]);
                assert.equal((await encoderModule.status()).state.srtla.running, true);
            } finally {
                await encoderModule.stop();
            }
        `;
        const proc = Bun.spawn([process.execPath, "-e", driver], {
            env: {
                ...process.env,
                TMPDIR: dir,
                PIPELINES_DIR: dir,
                ENCODER_BIN: binary,
                ENCODER_CONF: join(dir, "encoder.toml"),
                CTRLIRL_CODER_API: `127.0.0.1:${apiPort}`,
                SRTLA_SEND_BIN: join(dir, "missing-srtla-send"),
                TEST_ENCODER_EVENTS: join(dir, "encoder.log"),
                TEST_UPLINKS: uplinks,
            },
            stdout: "pipe",
            stderr: "pipe",
        });
        const [code, stdout, stderr] = await Promise.all([
            proc.exited,
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
        ]);
        if (code !== 0) throw new Error(stdout + stderr);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, 20_000);

test("encoder stderr is mirrored with readable messages at the original severity", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ctrlirl-encoder-test-"));
    const binary = join(dir, "test-encoder");
    try {
        await writeFile(join(dir, "audio_only"), "audiotestsrc ! appsink name=appsink");
        await writeFile(
            binary,
            `#!${process.execPath}
import { writeFileSync } from "node:fs";
const out = (line) => writeFileSync(2, line + "\\n");
setTimeout(() => {
    out(${JSON.stringify(String.raw`[ctrlirl-coder] time=2026-12-02T08:36:18.972+01:00 level=ERROR msg="srt: \"receiver\" unavailable" err=closed retry=3`)});
    out('failed to open /dev/video0: No such device');
    out('time=2026-12-02T08:36:20.000+01:00 level=INFO msg="previous connection failed"');
    out('time=2026-12-02T08:36:20.267+01:00 level=WARN msg="sink stats: read failed" err="srt: not connected"');
}, 50);
setInterval(() => {}, 1000);
`,
            { mode: 0o755 },
        );
        const driver = `
            import { flushLog, logEntries, logEvent } from "./client/backend/eventlog";
            import { writeFileAtomic } from "./client/backend/files";
            import { Supervisor } from "./client/backend/supervisor";
            import encoderModule from "./client/modules/encoder/backend";
            import assert from "node:assert/strict";

            const uplinks = {
                file: () => "/dev/null",
                ensure: async () => {},
                onChanged: () => () => {},
                add: async () => {}, remove: async () => {}, list: () => [],
            };
            const core = {
                config: { DRY_RUN: false }, state: { data: {} },
                writeFileAtomic, Supervisor, saveState: async () => {},
                notifyStateChange() {},
                logEvent,
                cancelAutostart() {},
                hasCapability: () => false,
                requireCapability: (name) => {
                    assert.equal(name, "network.uplinks");
                    return uplinks;
                },
            };
            encoderModule.bind(core);
            await encoderModule.start({ core, config: {}, log() {}, emit() {} });
            try {
                await encoderModule.dispatch("stream.start", {
                    pipeline: "audio_only", sink: "srt", remoteHost: "relay.example", remotePort: 6001,
                });
                for (let i = 0; i < 100 && logEntries().length < 3; ++i) {
                    await Bun.sleep(20);
                }
                assert.deepEqual(logEntries().map(({ level, section, message }) => ({ level, section, message })), [
                    { level: "error", section: "Encoder", message: 'srt: "receiver" unavailable closed retry=3' },
                    { level: "error", section: "Encoder", message: "failed to open /dev/video0: No such device" },
                    { level: "warn", section: "Encoder", message: "sink stats: read failed srt: not connected" },
                ]);
                assert.equal(
                    (await encoderModule.status()).state.encoder.lastError,
                    "failed to open /dev/video0: No such device",
                );
            } finally {
                await encoderModule.stop();
                await flushLog();
            }
        `;
        const proc = Bun.spawn([process.execPath, "-e", driver], {
            env: {
                ...process.env,
                TMPDIR: dir,
                PIPELINES_DIR: dir,
                ENCODER_BIN: binary,
                ENCODER_CONF: join(dir, "encoder.toml"),
                CTRLIRL_CODER_API: "",
                CONFIG_FILE: join(dir, "config.json"),
                STATE_FILE: join(dir, "state.json"),
                LOG_FILE: join(dir, "log.json"),
                LOG_LEVEL: "info",
            },
            stdout: "pipe",
            stderr: "pipe",
        });
        const [code, stdout, stderr] = await Promise.all([
            proc.exited,
            new Response(proc.stdout).text(),
            new Response(proc.stderr).text(),
        ]);
        if (code !== 0) throw new Error(stdout + stderr);
        const warning = "sink stats: read failed srt: not connected";
        const warnings = stdout
            .split("\n")
            .filter((line) => line.includes(warning))
            .map((line) => {
                const { level, section, msg } = JSON.parse(line);
                return { level, section, msg };
            });
        expect(warnings).toEqual([{ level: 40, section: "Encoder", msg: warning }]);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}, 20_000);
