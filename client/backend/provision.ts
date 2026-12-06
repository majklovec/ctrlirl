/*
 * Host provisioning applied when the setup wizard completes: the pieces the
 * first-login console script used to ask for interactively — locale/timezone,
 * the system user with passwordless sudo, and the hostname — now come from
 * the wizard's answers and are applied here.
 *
 * Every step is best-effort and never fails the wizard: a step that cannot run
 * (not root, --dry-run, missing tool) is recorded as a warning and the rest
 * still applies. Host paths resolve against the destination root
 * (`CTRLIRL_ROOT_OVERRIDE`, default `/`) like the declarative installer, and
 * `host.run` refuses to spawn a real command under the test suites — so a test
 * run never touches the machine it runs on.
 */

import { readFile } from "node:fs/promises";
import {
    type CommandOptions,
    type CommandResult,
    captureCommand,
} from "../../shared/process";
import { run as hostRun, isRoot, resolvePath } from "../install/host";
import { stateRoot } from "../install/state";
import { DRY_RUN } from "./config";
import { writeFileAtomic } from "./files";

/** What the wizard answered that touches the host. */
export interface ProvisionInput {
    /** Web-login username; the system account is derived from it. */
    username: string;
    /** Web-login password (plaintext, fed to chpasswd only). */
    password: string;
    /** Device name → /etc/hostname and the 127.0.1.1 hosts line. */
    hostname: string;
    /** IANA timezone, e.g. "Europe/Prague"; empty/undefined = leave as is. */
    timezone?: string;
}

export interface ProvisionResult {
    /** The system account created for the web user (normalized login name). */
    user?: string;
    /** True when /etc/hostname and the hosts line were rewritten. */
    hostnameApplied: boolean;
    /** Why nothing ran: not root, or --dry-run. */
    skipped?: "not-root" | "dry-run";
    /** Steps that could not run on this host (missing tool, permission, …). */
    warnings: string[];
}

/** RFC 952/1123 label — the same rule the console script enforced. */
const HOSTNAME_LABEL_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** IANA zone shape: Area/Location. */
const TIMEZONE_RE = /^[\w+-]+\/[\w+-]+$/;

/** Login name for a web username: lowercase, alphanumerics, `_` and `-` only. */
export const systemUserName = (username: string): string =>
    username
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[^a-z0-9_-]/g, "")
        .slice(0, 32);

/** Run a host command; failures never throw — they become warnings. */
async function step(
    warnings: string[],
    cmd: string,
    args: string[],
    opts: CommandOptions = {},
): Promise<boolean> {
    try {
        // host.run carries the test-safety guard (no real commands under
        // CTRLIRL_TEST=1); stdin input needs captureCommand, guarded here.
        if (process.env.CTRLIRL_TEST === "1")
            throw new Error(
                `step: refusing to execute real command in a test: ${cmd} ${args.join(" ")}`,
            );
        let env: Record<string, string> | undefined;
        if (opts.env) {
            env = {};
            for (const [key, value] of Object.entries(opts.env))
                if (value !== undefined) env[key] = value;
        }
        const result: CommandResult =
            opts.input === undefined
                ? await hostRun(cmd, args, env ? { env } : {})
                : await captureCommand(cmd, args, opts);
        if (result.exitCode !== 0) {
            warnings.push(
                `${cmd} ${args.join(" ")} failed (${result.exitCode}): ${result.stderr.trim() || "no output"}`,
            );
            return false;
        }
        return true;
    } catch (err: unknown) {
        warnings.push(`${cmd} ${args.join(" ")} failed: ${String(err)}`);
        return false;
    }
}

/** Create the system account for the web user and grant it passwordless sudo. */
async function provisionUser(
    input: ProvisionInput,
    warnings: string[],
): Promise<string | undefined> {
    const user = systemUserName(input.username);
    if (!user) {
        warnings.push(
            `username "${input.username}" has no characters valid in a system login`,
        );
        return undefined;
    }
    const existing = await captureCommand("id", ["--", user]).catch(
        (): { exitCode: number } => ({ exitCode: 1 }),
    );
    if (existing.exitCode !== 0) {
        await step(warnings, "useradd", [
            "--create-home",
            `--home-dir=/home/${user}`,
            `--shell=/bin/bash`,
            "--user-group",
            user,
        ]);
    }
    await step(warnings, "chpasswd", [], {
        input: `${user}:${input.password}\n`,
    });
    // The NOPASSWD rule covers the sudo group; make sure the account is in it.
    await step(warnings, "usermod", ["-aG", "sudo", user]);

    const sudoers = "/etc/sudoers.d/90-armbian-nopasswd";
    const content = "%sudo ALL=(ALL:ALL) NOPASSWD: ALL\n";
    const current = await readFile(
        resolvePath(stateRoot(), sudoers),
        "utf8",
    ).catch((): string | null => null);
    if (current !== content) {
        await writeFileAtomic(
            resolvePath(stateRoot(), sudoers),
            content,
            0o440,
        ).catch((err: unknown) => {
            warnings.push(`writing ${sudoers} failed: ${String(err)}`);
        });
    }
    return user;
}

/** Rewrite /etc/hostname and the 127.0.1.1 line of /etc/hosts. */
async function provisionHostname(
    hostname: string,
    warnings: string[],
): Promise<boolean> {
    if (!HOSTNAME_LABEL_RE.test(hostname)) {
        warnings.push(`invalid hostname label: ${hostname}`);
        return false;
    }
    const root = stateRoot();
    let hosts = await readFile(resolvePath(root, "/etc/hosts"), "utf8").catch(
        (): string | null => null,
    );
    if (hosts === null) hosts = "127.0.0.1\tlocalhost\n";
    const line = /^127\.0\.1\.1[ \t].*$/m;
    const replacement = `127.0.1.1\t${hostname}`;
    hosts = line.test(hosts)
        ? hosts.replace(line, replacement)
        : `${hosts.replace(/\n*$/, "\n")}${replacement}\n`;
    await writeFileAtomic(
        resolvePath(root, "/etc/hostname"),
        `${hostname}\n`,
        0o644,
    );
    await writeFileAtomic(resolvePath(root, "/etc/hosts"), hosts, 0o644);
    await step(warnings, "hostname", [hostname]);
    return true;
}

/** Set the system timezone (locale generation stays an image concern). */
async function provisionTimezone(
    timezone: string | undefined,
    warnings: string[],
): Promise<void> {
    if (!timezone) return;
    if (!TIMEZONE_RE.test(timezone)) {
        warnings.push(`invalid timezone: ${timezone}`);
        return;
    }
    await step(warnings, "timedatectl", ["set-timezone", timezone]);
}

/**
 * Apply the wizard's host-side answers. Never throws: every failure becomes a
 * `warnings` entry so finishing setup cannot be blocked by the host state.
 */
export async function provisionDevice(
    input: ProvisionInput,
): Promise<ProvisionResult> {
    const result: ProvisionResult = { hostnameApplied: false, warnings: [] };
    if (DRY_RUN) {
        result.skipped = "dry-run";
        return result;
    }
    if (!isRoot()) {
        result.skipped = "not-root";
        return result;
    }
    // SAFETY: under the test suites no real command may run — step() refuses
    // to spawn anything with CTRLIRL_TEST=1 before touching useradd/chpasswd.
    result.user = await provisionUser(input, result.warnings);
    result.hostnameApplied = await provisionHostname(
        input.hostname,
        result.warnings,
    );
    await provisionTimezone(input.timezone, result.warnings);
    return result;
}
