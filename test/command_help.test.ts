import { expect, test } from "bun:test";
import { chmod, mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandHelp } from "../shared/process";

test("help probes coalesce and refresh after an executable is replaced", async () => {
	const dir = await mkdtemp(join(tmpdir(), "ctrlirl-command-help-"));
	try {
		const bin = join(dir, "test-cli");
		const count = join(dir, "runs");
		const install = async (version: string, exitCode = 0) => {
			await Bun.write(
				`${bin}.new`,
				`#!/bin/sh\nprintf . >> '${count}'\nprintf '%s' '${version}' >&2\nexit ${exitCode}\n`,
			);
			await chmod(`${bin}.new`, 0o700);
			await rename(`${bin}.new`, bin);
		};

		await install("--old-flag");
		expect(await Promise.all([commandHelp(bin), commandHelp(bin)])).toEqual([
			"\n--old-flag",
			"\n--old-flag",
		]);
		expect(await commandHelp(bin)).toBe("\n--old-flag");
		expect(await Bun.file(count).text()).toBe(".");

		await install("--new-flag");
		expect(await commandHelp(bin)).toBe("\n--new-flag");
		expect(await Bun.file(count).text()).toBe("..");

		await install("--legacy", 1);
		expect(await commandHelp(bin)).toBe("\n--legacy");
		expect(await commandHelp(bin)).toBe("\n--legacy");
		expect(await Bun.file(count).text()).toBe("....");
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
