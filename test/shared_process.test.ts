import { describe, expect, it } from "bun:test";
import { captureCommand, commandText } from "../shared/process";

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
