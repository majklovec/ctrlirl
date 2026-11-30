import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
    mkdir,
    mkdtemp,
    readFile,
    rm,
    symlink,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunResult } from "../client/install/host";
import { installPlan } from "../client/install/installer";
import { buildPlan } from "../client/install/plan";
import { hooksProvider } from "../client/install/providers/hooks";
import type { RoleDefinition } from "../shared/contracts/roles";
import { appPath } from "../shared/paths";

const installScript = appPath("client/modules/encoder/install/install.sh");
const uninstallScript = appPath("client/modules/encoder/install/uninstall.sh");

let root: string;
let bin: string;
let log: string;

/** Every network/package tool logs its call; the encoder hook must not need any. */
const logging = (name: string): string => `#!/bin/sh
printf '${name}:%s\\n' "$*" >> "$TEST_LOG"
`;

beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "ctrlirl-encoder-install-"));
    bin = join(root, "bin");
    log = join(root, "calls.log");
    await mkdir(bin);
    for (const utility of ["dirname", "grep", "rm", "sh"]) {
        const path = Bun.which(utility);
        if (!path) throw new Error(`test requires ${utility}`);
        await symlink(path, join(bin, utility));
    }
    for (const name of [
        "curl",
        "apt-get",
        "dpkg",
        "dpkg-deb",
        "pkill",
        "systemctl",
    ])
        await writeFile(join(bin, name), logging(name), { mode: 0o755 });
    await writeFile(
        join(bin, "ctrlirl-coder"),
        "#!/bin/sh\necho --av-delay-ms --unmanaged-bitrate\n",
        { mode: 0o755 },
    );
    await writeFile(log, "");
});

afterEach(async () => {
    await rm(root, { recursive: true, force: true });
});

async function runScript(
    args: string[],
    extraEnv: Record<string, string> = {},
): Promise<RunResult> {
    const proc = Bun.spawn(["/bin/sh", ...args], {
        env: {
            PATH: bin,
            TMPDIR: root,
            TEST_LOG: log,
            ENCODER_BIN: join(bin, "ctrlirl-coder"),
            ...extraEnv,
        },
        stdout: "pipe",
        stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
        proc.exited,
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
    ]);
    return { exitCode, stdout, stderr };
}

const downloads = async (): Promise<string[]> =>
    (await readFile(log, "utf8"))
        .split("\n")
        .filter((line) => /^(curl|apt-get|dpkg|dpkg-deb):/.test(line));

describe("encoder install hook", () => {
    for (const args of [[], ["amd64"], ["arm64"]]) {
        test(`installs with the existing ctrlirl-coder and no srtla_send (${args.join(" ") || "native"})`, async () => {
            const result = await runScript([installScript, ...args]);
            expect(result.exitCode).toBe(0);
            expect(result.stdout).toContain("Stopping existing belaUI");
            expect(await downloads()).toEqual([]);
        });
    }

    test("rejects unsupported and extra architecture arguments", async () => {
        const unsupported = await runScript([installScript, "armhf"]);
        expect(unsupported.exitCode).toBe(1);
        expect(unsupported.stderr).toContain(
            "unsupported architecture 'armhf'",
        );
        const extra = await runScript([installScript, "amd64", "arm64"]);
        expect(extra.exitCode).toBe(1);
        expect(extra.stderr).toContain("usage: install.sh");
        expect(await downloads()).toEqual([]);
    });

    test("fails on an incompatible ctrlirl-coder", async () => {
        await writeFile(join(bin, "ctrlirl-coder"), "#!/bin/sh\necho old\n", {
            mode: 0o755,
        });
        const result = await runScript([installScript]);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toContain("not a compatible ctrlirl-coder");
    });

    test("uninstall leaves ctrlirl-coder untouched", async () => {
        const result = await runScript([uninstallScript]);
        expect(result.exitCode).toBe(0);
        expect(await readFile(join(bin, "ctrlirl-coder"), "utf8")).toContain(
            "--av-delay-ms",
        );
        expect(await readFile(log, "utf8")).toBe("");
    });
});

describe("encoder install plan", () => {
    const role: RoleDefinition = {
        id: "encoder",
        titleKey: "role.encoder",
        order: 1,
        requires: { modules: [{ name: "encoder", enabled: "on" }], capabilities: [] },
        provides: { capabilities: [] },
    };

    for (const board of ["generic", "raspberry_pi"] as const) {
        test(`the ${board} orchestrator passes the expected hook arguments`, async () => {
            const plan = await buildPlan(role, {}, { boardId: board });
            const commands: string[][] = [];
            const providers = [
                hooksProvider({
                    fake: async (cmd, args) => {
                        expect(cmd).toBe("sh");
                        commands.push(args);
                        return runScript(args);
                    },
                }),
            ];
            const previousRoot = process.env.CTRLIRL_ROOT_OVERRIDE;
            process.env.CTRLIRL_ROOT_OVERRIDE = root;
            try {
                const result = await installPlan(plan, { providers, cfg: {} });
                expect(result.ok).toBe(true);
            } finally {
                if (previousRoot === undefined)
                    delete process.env.CTRLIRL_ROOT_OVERRIDE;
                else process.env.CTRLIRL_ROOT_OVERRIDE = previousRoot;
            }
            expect(commands).toEqual([
                board === "raspberry_pi"
                    ? [installScript, "arm64"]
                    : [installScript],
            ]);
            expect(await downloads()).toEqual([]);
        });
    }
});
