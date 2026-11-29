import { describe, expect, it } from "bun:test";
import {
	captureCommand,
	captureCommandSync,
	commandText,
	findExecutable,
} from "../shared/process";

describe("shared process helpers", () => {
	it("captures stdout, stderr, and exit status", async () => {
		const result = await captureCommand(process.execPath, [
			"-e",
			"process.stdout.write('output'); process.stderr.write('diagnostic'); process.exitCode = 3;",
		]);

		expect(result).toEqual({
			exitCode: 3,
			stdout: "output",
			stderr: "diagnostic",
		});
	});

	it("writes optional input to the child process stdin", async () => {
		const result = await captureCommand(
			process.execPath,
			["-e", "process.stdin.pipe(process.stdout)"],
			{ input: "user:password\n" },
		);

		expect(result).toEqual({
			exitCode: 0,
			stdout: "user:password\n",
			stderr: "",
		});
	});

	it("captures synchronous commands and resolves executables", () => {
		const result = captureCommandSync(process.execPath, [
			"-e",
			"process.stdout.write('output'); process.stderr.write('diagnostic'); process.exitCode = 3;",
		]);

		expect(result).toEqual({
			exitCode: 3,
			stdout: "output",
			stderr: "diagnostic",
		});
		expect(findExecutable(process.execPath)).toBe(process.execPath);
		expect(findExecutable("ctrlirl-command-that-does-not-exist")).toBeNull();
	});

	it("trims successful output and includes stderr in failures", async () => {
		await expect(
			commandText(process.execPath, [
				"-e",
				"process.stdout.write('  value\\n  ')",
			]),
		).resolves.toBe("value");
		await expect(
			commandText(process.execPath, [
				"-e",
				"process.stderr.write('failure'); process.exitCode = 4;",
			]),
		).rejects.toThrow("failed: failure");
	});
});
