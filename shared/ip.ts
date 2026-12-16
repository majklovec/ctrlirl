/*
 * Read-only `ip` queries, shared by the modules that talk to the kernel
 * routing tables (network's interface detection, srtla's source routing).
 *
 * Always runs (read-only queries work under --dry-run too); writes go
 * through each module's dry-run aware `core.run`.
 */
import { captureCommandSync, commandText } from "@shared/process";

/** Source IPv4 selected by the kernel for an ordinary outbound route. */
export function defaultSourceIp(): string | null {
	const result = captureCommandSync("ip", ["route", "get", "1.1.0.1"]);
	return /\bsrc (\S+)/.exec(result.stdout)?.[1] ?? null;
}

let ipQueryForTest: ((args: string[]) => Promise<string>) | null = null;

/** Test seam: answer the read-only `ip` queries from a fixture (null restores the real `ip`). */
export function setIpQueryForTest(
	fn: ((args: string[]) => Promise<string>) | null,
): void {
	ipQueryForTest = fn;
}

/** Read-only `ip` query; throws with the stderr message on failure. */
export async function ipQuery(args: string[]): Promise<string> {
	if (ipQueryForTest) return ipQueryForTest(args);
	return commandText("ip", args);
}
