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
	options: {
		method?: string;
		body?: unknown;
		cookie?: string;
		headers?: Record<string, string>;
	} = {},
): Promise<Response> {
	const { method, body, cookie, headers } = options;
	return fetch(`${baseUrl}${path}`, {
		method: method ?? (body === undefined ? "GET" : "POST"),
		redirect: "manual",
		headers: {
			...(body === undefined ? {} : { "content-type": "application/json" }),
			...(cookie ? { cookie } : {}),
			...headers,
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

async function jsonOf<T>(
	response: Response,
	expectedStatus: number,
): Promise<T> {
	if (response.status !== expectedStatus)
		throw new Error(
			`Expected HTTP ${expectedStatus}, got ${response.status}: ${await response.text()}`,
		);
	return (await response.json()) as T;
}

/** A registration invite code, minted by the admin (the first account). */
export async function invitationCode(
	baseUrl: string,
	adminCookie: string,
): Promise<string> {
	const res = await api(baseUrl, "/api/invitations", {
		method: "POST",
		cookie: adminCookie,
	});
	return (await jsonOf<{ code: string }>(res, 201)).code;
}

/** Create a project owned by the session's user and return its id. */
export async function createProject(
	baseUrl: string,
	cookie: string,
	name: string,
): Promise<string> {
	const res = await api(baseUrl, "/api/projects", { cookie, body: { name } });
	return (await jsonOf<{ project: { id: string } }>(res, 201)).project.id;
}

/** Add `memberCookie`'s user to the project through an invite link. */
export async function joinProject(
	baseUrl: string,
	ownerCookie: string,
	projectId: string,
	role: "editor" | "viewer",
	memberCookie: string,
): Promise<void> {
	const invite = await api(baseUrl, `/api/projects/${projectId}/invites`, {
		cookie: ownerCookie,
		body: { role },
	});
	const { url } = (await jsonOf<{ invite: { url: string } }>(invite, 201))
		.invite;
	const joined = await api(
		baseUrl,
		`/api/projects/join/${url.split("/").pop()}`,
		{ method: "POST", cookie: memberCookie },
	);
	await jsonOf(joined, 200);
}

/** The project's own token: device connections and overlay runtime URLs. */
export async function projectToken(
	baseUrl: string,
	cookie: string,
	projectId: string,
): Promise<string> {
	const res = await api(baseUrl, `/api/projects/${projectId}/token`, {
		cookie,
	});
	return (await jsonOf<{ token: string }>(res, 200)).token;
}

const HeaderWebSocket = WebSocket as unknown as new (
	url: string,
	options?: { headers?: Record<string, string> },
) => WebSocket;

/**
 * Open a WebSocket with request headers. Resolves once it is open; rejects
 * when the server refuses the upgrade.
 */
export function openSocket(
	baseUrl: string,
	path: string,
	headers: Record<string, string>,
): Promise<WebSocket> {
	const url = `${baseUrl.replace(/^http/, "ws")}${path}`;
	const socket = new HeaderWebSocket(url, { headers });
	return new Promise((resolve, reject) => {
		const timeout = setTimeout(() => {
			socket.close();
			reject(new Error(`WebSocket connection timed out: ${path}`));
		}, 5_000);
		socket.addEventListener(
			"open",
			() => {
				clearTimeout(timeout);
				resolve(socket);
			},
			{ once: true },
		);
		socket.addEventListener(
			"error",
			() => {
				clearTimeout(timeout);
				reject(new Error(`WebSocket connection refused: ${path}`));
			},
			{ once: true },
		);
	});
}

/** Connect a device to the project the token belongs to. */
export function connectDevice(
	baseUrl: string,
	token: string,
	deviceId: string,
	role = "ctrlink_relay",
): Promise<WebSocket> {
	return openSocket(baseUrl, "/device", {
		authorization: `Bearer ${token}`,
		"x-device-id": deviceId,
		"x-device-role": role,
	});
}
