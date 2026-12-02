/*
 * `--version` prints the app version and exits, and the help output shows it
 * right below the usage line — for the server and the device client alike.
 */
import { expect, test } from "bun:test";
import { join } from "node:path";
import { APP_VERSION } from "../generated/version";

const root = join(import.meta.dir, "..");

const run = (script: string, ...args: string[]) =>
	Bun.spawnSync([process.execPath, script, ...args], {
		cwd: root,
		stdout: "pipe",
		stderr: "pipe",
		timeout: 60_000,
	});

for (const script of ["server/main.ts", "client/backend/client.ts"]) {
	test(`${script} --version prints the app version and exits 0`, () => {
		const result = run(script, "--version");
		expect(result.exitCode, result.stderr.toString()).toBe(0);
		expect(result.stdout.toString().trim()).toBe(APP_VERSION);
	});

	test(`${script} -h shows the version below the usage line`, () => {
		const result = run(script, "-h");
		expect(result.exitCode, result.stderr.toString()).toBe(0);
		const [usage, version, ...rest] = result.stdout.toString().split("\n");
		expect(rest.join("\n")).toContain("Options:");
		expect(usage).toMatch(/^\w+ \[/);
		expect(version).toBe(`version: ${APP_VERSION}`);
	});
}
