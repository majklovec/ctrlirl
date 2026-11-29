import { commandText } from "../../shared/process";
import { DRY_RUN } from "./config";

/** Run a command and return its trimmed stdout; throws with stderr on failure. */
export const query = commandText;

/** Like query(), but only printed under --dry-run (ModemManager / NetworkManager calls still run). */
export async function run(
    cmd: string,
    args: string[],
    ignoreError = false,
): Promise<string> {
    if (DRY_RUN && !cmd.includes("mmcli") && !cmd.includes("nmcli")) {
        console.log(`[DRY-RUN] ${cmd} ${args.join(" ")}`);
        return "";
    }
    try {
        return await query(cmd, args);
    } catch (err: unknown) {
        if (ignoreError) return "";
        throw err;
    }
}

export const ip = (args: string[], ignoreError = false) =>
    run("ip", args, ignoreError);
