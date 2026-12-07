/*
 * The device CLI's install surface (handoff §13), as yargs commands.
 * `client.ts` calls `installCli()` BEFORE the app graph loads:
 *
 *   bun client/backend/client.ts --role <role> [start]
 *   bun client/backend/client.ts --role <role> install   [--dry-run] [--install-deps]
 *   bun client/backend/client.ts --role <role> uninstall [--dry-run] [--purge]
 *   bun client/backend/client.ts --role <role> reinstall [--dry-run]
 *   bun client/backend/client.ts --role <new> switch-from <old> [--dry-run]
 *   bun client/backend/client.ts install validate
 *   bun client/backend/client.ts --help
 *
 * Returning "handled" means the subcommand finished (the caller exits the
 * process); "start" means the process continues into the normal app
 * (auto-installing the role first when its state is missing — §13).
 *
 * Exit codes: 0 success, 1 validation error, 2 install error (state
 * preserved), 3 not root.
 */

import { validateAllInstallSpecs } from "../../scripts/validate_install";
import { appCli, appVersion, type EnvOption } from "../../shared/args";
import type { RoleDefinition } from "../../shared/contracts/roles";
import {
    BOARD_IDS,
    type BoardId,
    detectBoardId,
} from "../../shared/install/board";
import type { InstallPlan } from "../../shared/install/types";
import { installModuleRoot } from "../../shared/paths";
import { defaultRole, ROLES, registeredRoleIds } from "../../shared/registry";
import { coreOptions } from "../backend/options";
import { type AutoInstallOpts, autoInstallRole } from "./auto_install";
import { renderDryRun } from "./dryrun";
import { isRoot } from "./host";
import { InstallError, installPlan, uninstallRole } from "./installer";
import { buildPlan } from "./plan";
import { realProviderBundle } from "./providers";
import { switchRole } from "./switch";

export type CliOutcome = "start" | "handled";

/**
 * The `--install-deps` flag the process was started with. The runtime install
 * paths (the setup wizard and the settings-page role switch in backend
 * methods.ts) run inside the served process — long after argv parsing — so
 * they read this instead of re-parsing: a device service started with
 * `--install-deps` must apt-install missing packages on those paths too, not
 * only for the CLI subcommands.
 */
let cliInstallDeps = false;

/** Whether the process was started with `--install-deps`. */
export const installDepsRequested = (): boolean => cliInstallDeps;

const options = {
    ...coreOptions,
    board: {
        type: "string",
        env: "BOARD_ID",
        choices: BOARD_IDS,
        describe: "Board the install rules target (default: detected)",
    },
    "install-deps": {
        type: "boolean",
        default: false,
        describe: "install: also install the system packages",
    },
    purge: {
        type: "boolean",
        default: false,
        describe: "uninstall: also remove the module data",
    },
    "skip-install": {
        type: "boolean",
        default: false,
        describe: "start: report missing install state instead of applying it",
    },
} as const satisfies Record<string, EnvOption>;

interface Args {
    role?: string;
    config: string;
    board?: string;
    "dry-run": boolean;
    "install-deps": boolean;
    purge: boolean;
    "skip-install": boolean;
}

interface Context {
    roleId: string;
    role: RoleDefinition;
    cfg: Record<string, unknown>;
    providers: ReturnType<typeof realProviderBundle>;
    installOpts: AutoInstallOpts & { purge: boolean; moduleRoot: string };
    plan: InstallPlan;
    dryRun: boolean;
}

const roleDef = (roleId: string): RoleDefinition => {
    const def = ROLES.find((r) => r.id === roleId);
    if (!def) {
        console.error(
            `unknown role: ${roleId} (registered: ${ROLES.map((r) => r.id).join(", ")})`,
        );
        process.exit(1);
    }
    return def;
};

/** The device config (top level) for {{cfg:…}} — same file main.ts would read. */
const loadCfg = async (file: string): Promise<Record<string, unknown>> => {
    const data = await Bun.file(file)
        .json()
        .catch((): null => null);
    return (typeof data === "object" && data !== null ? data : {}) as Record<
        string,
        unknown
    >;
};

/** The role, its config and its install plan — shared by every command but `validate`. */
async function context(args: Args): Promise<Context> {
    cliInstallDeps = args["install-deps"] === true;
    const roleId = args.role ?? defaultRole();
    const role = roleDef(roleId);
    const cfg = await loadCfg(args.config);
    const providers = realProviderBundle();
    // The install specs/hooks are on-disk sidecar trees, so anchor on the
    // physical base (real dir of the compiled binary / repo root in dev) — not
    // the virtual $bunfs `import.meta.url` — exactly where scripts/package_
    // client.ts ships them.
    const moduleRoot = installModuleRoot();
    // `--board`/`BOARD_ID` overrides auto-detection of the running board.
    const boardId =
        (args.board as BoardId | undefined) ?? (await detectBoardId());
    let plan: InstallPlan;
    try {
        plan = await buildPlan(role, cfg, { moduleRoot, boardId });
    } catch (err) {
        console.error(
            `install: plan validation failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        process.exit(1);
    }
    return {
        roleId,
        role,
        cfg,
        providers,
        installOpts: {
            providers,
            cfg,
            installDeps: args["install-deps"],
            purge: args.purge,
            skip: args["skip-install"],
            moduleRoot,
            boardId,
        },
        plan,
        dryRun: args["dry-run"],
    };
}

function validate(): never {
    const { failed } = validateAllInstallSpecs();
    process.exit(failed ? 1 : 0);
}

async function install({ plan, providers, cfg, installOpts, dryRun }: Context) {
    if (dryRun) {
        console.log(await renderDryRun(plan, "install", { providers, cfg }));
        process.exit(0);
    }
    requireRoot();
    try {
        const res = await installPlan(plan, installOpts);
        for (const m of res.results) for (const l of m.lines) console.log(l);
        console.log(`installed role ${res.role}`);
        process.exit(0);
    } catch (err) {
        failInstall(err);
    }
}

async function uninstall(ctx: Context) {
    const { roleId, plan, providers, cfg, installOpts, dryRun } = ctx;
    if (dryRun) {
        console.log(await renderDryRun(plan, "uninstall", { providers, cfg }));
        process.exit(0);
    }
    requireRoot();
    try {
        const res = await uninstallRole(roleId, plan, installOpts);
        for (const m of res.results) for (const l of m.lines) console.log(l);
        console.log(`uninstalled role ${res.role}`);
        process.exit(0);
    } catch (err) {
        failInstall(err);
    }
}

async function reinstall(ctx: Context) {
    const { roleId, plan, providers, cfg, installOpts, dryRun } = ctx;
    if (dryRun) {
        console.log(await renderDryRun(plan, "install", { providers, cfg }));
        process.exit(0);
    }
    requireRoot();
    try {
        const un = await uninstallRole(roleId, plan, {
            ...installOpts,
            installDeps: false,
        });
        for (const m of un.results) for (const l of m.lines) console.log(l);
        const in2 = await installPlan(plan, installOpts);
        for (const m of in2.results) for (const l of m.lines) console.log(l);
        console.log(`reinstalled role ${roleId}`);
        process.exit(0);
    } catch (err) {
        failInstall(err);
    }
}

async function switchFrom(ctx: Context, oldRole: string) {
    const { roleId, role, plan, providers, cfg, installOpts, dryRun } = ctx;
    const old = roleDef(oldRole);
    if (dryRun) {
        const oldPlan = await buildPlan(old, cfg, {
            moduleRoot: installOpts.moduleRoot,
            boardId: installOpts.boardId,
        });
        console.log(
            await renderDryRun(oldPlan, "uninstall", { providers, cfg }),
        );
        console.log();
        console.log(await renderDryRun(plan, "install", { providers, cfg }));
        process.exit(0);
    }
    requireRoot();
    try {
        const res = await switchRole(oldRole, roleId, role, {
            ...installOpts,
            oldRoleDef: old,
        });
        console.log(
            `switched ${oldRole} → ${roleId} (shared: ${res.unchanged.join(", ") || "none"}; removed: ${res.removed.join(", ") || "none"}; added: ${res.added.join(", ") || "none"})`,
        );
        process.exit(0);
    } catch (err) {
        failInstall(err);
    }
}

/** `start` (explicit or implicit): auto-install the role when its state is missing or incomplete. */
async function start({ roleId, installOpts }: Context): Promise<void> {
    const auto = await autoInstallRole(roleId, installOpts);
    if (auto.error !== undefined) failInstall(auto.error);
    if (auto.missing.length === 0) return;
    if (auto.skipped === "skip") {
        console.warn(
            `install: state for role ${roleId} is incomplete (${auto.missing.join(", ")}) but --skip-install was given — continuing`,
        );
        return;
    }
    if (auto.skipped === "not-root") {
        // The explicit `install` command hard-requires root, but `start`
        // must not break non-root dev runs: warn and continue as before.
        console.warn(
            `install: state for role ${roleId} is missing (${auto.missing.join(", ")} have no rules applied) and this process is not root — continuing without installing; run \`sudo ${process.argv[1]} --role ${roleId} install\` to apply the rules`,
        );
        return;
    }
    console.log(
        `install: no state for role ${roleId} — auto-installing before start`,
    );
    for (const line of auto.lines) console.log(line);
}

export async function installCli(): Promise<CliOutcome> {
    let outcome: CliOutcome = "handled";
    const clientCli = await appCli(options);
    await clientCli
        .scriptName("client")
        .usage(
            `$0 [command] [options]\nversion: ${await appVersion}\n\nEvery option also reads its env var (CLI > env > config file > default). Module options are documented in the README.`,
        )
        .command(
            ["start", "$0"],
            "Install the role's missing rules, then run the device",
            (y) => y.demandCommand(0, 0),
            async (args) => {
                await start(await context(args));
                outcome = "start";
            },
        )
        .command(
            "install",
            "Apply the role's install rules",
            (y) =>
                y.command(
                    "validate",
                    "Check every module's install spec",
                    {},
                    validate,
                ),
            async (args) => install(await context(args)),
        )
        .command(
            "uninstall",
            "Remove the role's install rules",
            (y) => y,
            async (args) => uninstall(await context(args)),
        )
        .command(
            "reinstall",
            "Uninstall, then install the role's rules",
            (y) => y,
            async (args) => reinstall(await context(args)),
        )
        .command(
            "switch-from <old>",
            "Switch the host from the <old> role to --role",
            (y) =>
                y.positional("old", {
                    type: "string",
                    choices: registeredRoleIds(),
                    demandOption: true,
                }),
            async (args) => switchFrom(await context(args), args.old),
        )
        .command("validate", "Check every module's install spec", {}, validate)
        .help()
        .alias("h", "help")
        .fail((msg, err) => {
            console.error(msg ?? err?.message);
            process.exit(1);
        })
        .parseAsync();
    return outcome;
}

/* ── shared helpers ─────────────────────────────────────────────────────── */

function requireRoot(): void {
    if (!isRoot()) {
        console.error(
            "install: this operation changes the host and must run as root (try `sudo`)",
        );
        process.exit(3);
    }
}

function failInstall(err: unknown): never {
    console.error(
        `install failed: ${err instanceof InstallError ? `[${err.module}] ${err.message}` : err instanceof Error ? err.message : String(err)}`,
    );
    process.exit(2);
}
