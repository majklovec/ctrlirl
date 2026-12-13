/*
 * Boots the control server (`bun server/main.ts`) on a free port against a
 * throwaway database and storage directory, for HTTP-level contract tests.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const projectRoot = join(import.meta.dir, "..", "..");

export interface ControlServer {
	baseUrl: string;
	/** The server's `--storage` directory (assets, overlay templates). */
	storageDir: string;
	stop(): Promise<void>;
}

async function availablePort(): Promise<number> {
	const listener = createServer();
	await new Promise<void>((resolve, reject) => {
		listener.once("error", reject);
		listener.listen(0, "127.0.0.1", () => resolve());
	});
	const address = listener.address();
	if (!address || typeof address === "string")
		throw new Error("Unable to allocate a local TCP port");
	await new Promise<void>((resolve, reject) => {
		listener.close((error) => (error ? reject(error) : resolve()));
	});
	return address.port;
}

/** The developer's OAuth and Sentry settings must not leak into the server under test. */
function scrubbedEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env))
		if (value !== undefined && !key.startsWith("AUTH_") && key !== "SENTRY_DSN")
			env[key] = value;
	return env;
}

export async function startControlServer(
	extraArgs: string[] = [],
): Promise<ControlServer> {
	const tempDir = await mkdtemp(join(tmpdir(), "ctrlirl-server-test-"));
	const storageDir = join(tempDir, "storage");
	const port = await availablePort();
	const child = Bun.spawn(
		[
			process.execPath,
			"server/main.ts",
			"--host",
			"127.0.0.1",
			"--port",
			String(port),
			"--db",
			join(tempDir, "database.sqlite"),
			"--storage",
			storageDir,
			...extraArgs,
		],
		{
			cwd: projectRoot,
			env: scrubbedEnv(),
			stdout: "ignore",
			stderr: "ignore",
		},
	);
	const baseUrl = `http://127.0.0.1:${port}`;
	const stop = async (): Promise<void> => {
		child.kill();
		await child.exited;
		await rm(tempDir, { recursive: true, force: true });
	};

	const deadline = Date.now() + 30_000;
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(`${baseUrl}/healthz`, {
				signal: AbortSignal.timeout(500),
			});
			if (response.ok) return { baseUrl, storageDir, stop };
			lastError = new Error(`Health check returned ${response.status}`);
		} catch (error) {
			lastError = error;
		}
		await Bun.sleep(50);
	}
	await stop();
	throw new Error(
		`Control server did not start: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
	);
}

/** JSON request helper: `body` makes it a POST unless `method` says otherwise. */
export function api(
	baseUrl: string,
	path: string,
	options: { method?: string; body?: unknown; cookie?: string } = {},
): Promise<Response> {
	const { method, body, cookie } = options;
	return fetch(`${baseUrl}${path}`, {
		method: method ?? (body === undefined ? "GET" : "POST"),
		redirect: "manual",
		headers: {
			...(body === undefined ? {} : { "content-type": "application/json" }),
			...(cookie ? { cookie } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
}

/** Register an account (the first one needs no invite) and return its session cookie. */
export async function registerAndLogin(
	baseUrl: string,
	username: string,
	password: string,
	invite?: string,
): Promise<string> {
	const registered = await api(baseUrl, "/api/register", {
		body: { username, password, ...(invite ? { invite } : {}) },
	});
	if (registered.status !== 201)
		throw new Error(`Registration failed: HTTP ${registered.status}`);
	const login = await api(baseUrl, "/api/login", {
		body: { username, password },
	});
	const cookie = login.headers.get("set-cookie")?.split(";")[0];
	if (login.status !== 200 || !cookie)
		throw new Error(`Login failed: HTTP ${login.status}`);
	return cookie;
}
