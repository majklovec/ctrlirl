import { stat } from "node:fs/promises";
import { errorMessage } from "@shared/util";

export interface CommandResult {
	exitCode: number;
	stdout: string;
	stderr: string;
}

export interface CommandOptions {
	env?: typeof process.env;
	input?: string;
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
			...(options.input !== undefined
				? { stdin: "pipe" as const }
				: options.stdin
					? { stdin: options.stdin }
					: {}),
			...(options.env ? { env: options.env } : {}),
		});
		if (options.input !== undefined) {
			const stdin = proc.stdin;
			if (!stdin) throw new Error("stdin pipe was not created");
			stdin.write(options.input);
			stdin.end();
		}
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

const HELP_CACHE_LIMIT = 8;
const helpCache = new Map<string, { stamp: string; text: Promise<string> }>();

async function readCommandHelp(bin: string) {
	const { stdout, stderr, exitCode } = await captureCommand(bin, ["--help"], {
		stdin: "ignore",
	});
	return { text: `${stdout}\n${stderr}`, exitCode };
}

/** Reuse successful probes until the executable is modified or replaced. */
export async function commandHelp(bin: string): Promise<string> {
	const path = findExecutable(bin);
	const info = path ? await stat(path).catch(() => undefined) : undefined;
	if (!path || !info) return (await readCommandHelp(bin)).text;

	const stamp = `${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`;
	const cached = helpCache.get(path);
	if (cached?.stamp === stamp) return cached.text;

	const text = readCommandHelp(bin).then(({ text, exitCode }) => {
		// Some versions print valid help with a nonzero exit code. Return
		// that output, but don't cache it: a failed spawn must be retriable.
		if (exitCode !== 0 && helpCache.get(path)?.text === pending.text) {
			helpCache.delete(path);
		}
		return text;
	});
	const pending = { stamp, text };
	helpCache.delete(path);
	helpCache.set(path, pending);
	if (helpCache.size > HELP_CACHE_LIMIT) {
		const oldest = helpCache.keys().next();
		if (!oldest.done) helpCache.delete(oldest.value);
	}
	return pending.text;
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
