import { test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("ctrlirl-coder starts with TOML and reloads bitrate settings on SIGHUP", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ctrlirl-encoder-test-"));
    const binary = join(dir, "test-encoder");
    const conf = join(dir, "encoder.toml");
    const events = join(dir, "encoder.log");
    try {
        await writeFile(join(dir, "audio_only"), "audiotestsrc ! appsink name=appsink");
        await writeFile(
            binary,
            `#!${process.execPath}
import { appendFileSync, readFileSync } from "node:fs";
const args = Bun.argv.slice(2);
const record = (value) => appendFileSync(process.env.TEST_ENCODER_EVENTS, JSON.stringify(value) + "\\n");
process.on("SIGHUP", () => record(Bun.TOML.parse(readFileSync(args[1], "utf8"))));
record(args);
setInterval(() => {}, 1000);
`,
            { mode: 0o755 },
        );
        const driver = `
            import { writeFileAtomic } from "./client/backend/files";
            import { Supervisor } from "./client/backend/supervisor";
            import { bindCore, data } from "./client/modules/encoder/core";
            import { coderConfig, encoder } from "./client/modules/encoder/encoder";
            import { readFile, stat } from "node:fs/promises";
            import assert from "node:assert/strict";

            async function waitForEvents(count) {
                for (let i = 0; i < 100; ++i) {
                    const text = await readFile(process.env.TEST_ENCODER_EVENTS, "utf8")
                        .catch((err) => { if (err.code === "ENOENT") return ""; throw err; });
                    const lines = text.split("\\n").slice(0, -1);
                    if (lines.length >= count) return lines.map((line) => JSON.parse(line));
                    await Bun.sleep(20);
                }
                throw new Error("Missing encoder events: expected " + count);
            }

            bindCore({
                config: { DRY_RUN: false }, state: { data: {} },
                writeFileAtomic, Supervisor, saveState: async () => {},
                notifyStateChange() {}, logEvent() {},
            });
            data().ceracoder = { ...coderConfig(), balancer: "aimd", minBitrate: 700 };

            const streamid = '#!::r=foo"bar\\\\baz,m=publish';
            const config = Bun.file(process.env.ENCODER_CONF);
            try {
                await encoder().start({
                    pipeline: "audio_only", host: "127.0.0.1", port: "9000",
                    maxBitrate: 2200, delay: -125, latency: 1600, streamid,
                    bitrateOverlay: true,
                });
                const [args] = await waitForEvents(1);
                assert.deepEqual(args, [
                    "--config", process.env.ENCODER_CONF, "--pipeline",
                    process.env.TMPDIR + "/ctrlirl-coder.pipeline", "--av-delay-ms",
                    "-125", "--unmanaged-bitrate",
                ]);
                assert.equal((await stat(process.env.ENCODER_CONF)).mode & 0o777, 0o600);
                const initial = Bun.TOML.parse(await config.text());
                assert.equal(initial.sink, "srt");
                assert.deepEqual(initial.general, { min_bitrate: 700, max_bitrate: 2200, balancer: "aimd" });
                assert.deepEqual(initial.srt, { uri: "srt://127.0.0.1:9000", latency: 1600, streamid });
                assert.deepEqual(initial.overlay, { enabled: true });
                const pid = encoder().status().pid;
                await encoder().setBitrate(800, 3600);
                const [, reloaded] = await waitForEvents(2);
                assert.equal(reloaded.general.min_bitrate, 800);
                assert.equal(reloaded.general.max_bitrate, 3600);
                assert.equal(reloaded.srt.streamid, streamid);
                assert.equal(encoder().status().pid, pid);
            } finally {
                await encoder().stop();
            }
        `;
        const proc = Bun.spawn([process.execPath, "-e", driver], {
            env: {
                ...process.env,
                TMPDIR: dir,
                PIPELINES_DIR: dir,
                ENCODER_BIN: binary,
                ENCODER_CONF: conf,
                TEST_ENCODER_EVENTS: events,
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
});
