import { errorMessage } from "./util";

export interface CommandResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

export interface CommandOptions {
	env?: typeof process.env;
	stdin?: "ignore";
}

/** Spawn a command without a shell and capture both output streams. */
export async function captureCommand(
	cmd: string,
	args: string[],
	options: CommandOptions = {},
): Promise<CommandResult> {
	try {
		const proc = Bun.spawn([cmd, ...args], {
			stdout: "pipe",
			stderr: "pipe",
			...(options.stdin ? { stdin: options.stdin } : {}),
			...(options.env ? { env: options.env } : {}),
		});
		const [exitCode, stdout, stderr] = await Promise.all([
			proc.exited,
			new Response(proc.stdout).text(),
			new Response(proc.stderr).text(),
		]);
		return { exitCode, stdout, stderr };
	} catch (error: unknown) {
		return { exitCode: 1, stdout: "", stderr: errorMessage(error) };
	}
}

export function captureCommandSync(
	cmd: string,
	args: string[],
	options: CommandOptions = {},
): CommandResult {
	try {
		const result = Bun.spawnSync([cmd, ...args], {
			stdout: "pipe",
			stderr: "pipe",
			...(options.stdin ? { stdin: options.stdin } : {}),
			...(options.env ? { env: options.env } : {}),
		});
		return {
			exitCode: result.exitCode,
			stdout: result.stdout.toString(),
			stderr: result.stderr.toString(),
		};
	} catch (error: unknown) {
		return { exitCode: 1, stdout: "", stderr: errorMessage(error) };
	}
}

export function findExecutable(name: string): string | null {
	return Bun.which(name);
}

/** Some tools print help to stderr or return a nonzero exit code. */
export async function commandHelp(bin: string): Promise<string> {
	const { stdout, stderr } = await captureCommand(bin, ["--help"], {
		stdin: "ignore",
	});
	return `${stdout}\n${stderr}`;
}

/** Run a command and return trimmed stdout, throwing with stderr on failure. */
export async function commandText(
	cmd: string,
	args: string[],
): Promise<string> {
	const result = await captureCommand(cmd, args);
	if (result.exitCode !== 0) {
		throw new Error(
			`${cmd} ${args.join(" ")} failed: ${result.stderr || `exit code ${result.exitCode}`}`,
		);
	}
	return result.stdout.trim();
}
