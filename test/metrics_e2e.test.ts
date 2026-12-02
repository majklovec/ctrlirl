import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const projectRoot = join(import.meta.dir, "..");
const username = "metrics-e2e";
const password = "test-password-123";
const deviceId = "metrics-e2e-device";
const deviceIdB = "metrics-e2e-device-b";
const BunWebSocket = WebSocket as unknown as new (
	url: string,
	options?: Bun.WebSocketOptions,
) => Bun.WebSocket;

const STALE_MS = 2500;

let tempDir: string;
let port: number;
let serverProcess: ReturnType<typeof Bun.spawn> | undefined;
let baseUrl: string;
let cookie: string;
let projectAToken: string;
let projectBToken: string;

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

async function startServer(): Promise<void> {
	serverProcess = Bun.spawn(
		[
			process.execPath,
			"server/main.ts",
			"--host",
			"127.0.0.1",
			"--port",
			String(port),
			"--db",
			join(tempDir, "users.sqlite"),
		],
		{
			cwd: projectRoot,
			stdout: "ignore",
			stderr: "ignore",
			env: { ...process.env, CTRLIRL_METRICS_STALE_MS: String(STALE_MS) },
		},
	);
	baseUrl = `http://127.0.0.1:${port}`;

	const deadline = Date.now() + 30_000;
	let lastError: unknown;
	while (Date.now() < deadline) {
		try {
			const response = await fetch(`${baseUrl}/healthz`, {
				signal: AbortSignal.timeout(500),
			});
			if (response.ok) return;
			lastError = new Error(`Health check returned ${response.status}`);
		} catch (error) {
			lastError = error;
		}
		await Bun.sleep(50);
	}
	await stopServer();
	throw new Error(
		`Control server did not start: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
	);
}

async function stopServer(): Promise<void> {
	const child = serverProcess;
	serverProcess = undefined;
	if (!child) return;
	child.kill();
	await child.exited;
}

async function createProjectToken(name: string): Promise<string> {
	const project = await fetch(`${baseUrl}/api/projects`, {
		method: "POST",
		headers: { cookie, "content-type": "application/json" },
		body: JSON.stringify({ name }),
	});
	expect(project.status).toBe(201);
	const { project: p } = (await project.json()) as {
		project: { id: string };
	};
	const res = await fetch(`${baseUrl}/api/projects/${p.id}/tokens`, {
		method: "POST",
		headers: { cookie },
	});
	expect(res.status).toBe(201);
	return ((await res.json()) as { token: { token: string } }).token.token;
}

async function connectDevice(
	token: string,
	id: string,
): Promise<Bun.WebSocket> {
	const socket = new BunWebSocket(`${baseUrl}/device`, {
		headers: {
			"x-device-id": id,
			authorization: `Bearer ${token}`,
		},
	});
	await new Promise<void>((resolve, reject) => {
		const timeout = setTimeout(() => {
			socket.close();
			reject(new Error(`WebSocket connection timed out for ${id}`));
		}, 5_000);
		socket.addEventListener(
			"open",
			() => {
				clearTimeout(timeout);
				resolve();
			},
			{ once: true },
		);
		socket.addEventListener(
			"error",
			() => {
				clearTimeout(timeout);
				reject(new Error(`WebSocket connection failed for ${id}`));
			},
			{ once: true },
		);
	});
	return socket;
}

function metricsFrame(role: string, value: number): string {
	return JSON.stringify({
		type: "metrics.report",
		data: {
			protocol: 1,
			timestamp: Date.now(),
			uptimeSeconds: 1,
			role,
			samples: [
				{
					type: "counter",
					name: "ctrlirl_test_total",
					help: "Test counter.",
					labels: {},
					value,
				},
			],
		},
	});
}

async function scrape(token: string): Promise<Response> {
	return fetch(`${baseUrl}/metrics`, {
		headers: { authorization: `Bearer ${token}` },
	});
}

describe("server GET /metrics end to end", () => {
	beforeAll(async () => {
		tempDir = await mkdtemp(join(tmpdir(), "ctrlirl-metrics-e2e-"));
		port = await availablePort();
		await startServer();

		const registration = await fetch(`${baseUrl}/api/register`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username, password }),
		});
		expect(registration.status).toBe(201);
		const login = await fetch(`${baseUrl}/api/login`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ username, password }),
		});
		expect(login.status).toBe(200);
		cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
		projectAToken = await createProjectToken("Metrics A");
		projectBToken = await createProjectToken("Metrics B");
	});

	afterAll(async () => {
		await stopServer();
		if (tempDir) await rm(tempDir, { recursive: true, force: true });
	});

	test("rejects unauthenticated and bogus-token scrapes", async () => {
		expect((await fetch(`${baseUrl}/metrics`)).status).toBe(401);
		expect(
			(
				await fetch(`${baseUrl}/metrics`, {
					headers: { authorization: "Bearer not-a-token" },
				})
			).status,
		).toBe(401);
	});

	test("renders server metrics and the device snapshot for its project", async () => {
		const socket = await connectDevice(projectAToken, deviceId);
		try {
			socket.send(metricsFrame("encoder", 42));
			// The push lands asynchronously in the store; poll briefly.
			let body = "";
			for (let i = 0; i < 40; i++) {
				const response = await scrape(projectAToken);
				expect(response.status).toBe(200);
				expect(response.headers.get("content-type")).toContain(
					"text/plain; version=0.0.4",
				);
				body = await response.text();
				if (body.includes(deviceId)) break;
				await Bun.sleep(50);
			}
			expect(body).toContain("ctrlirl_server_info{");
			expect(body).toContain(
				`ctrlirl_test_total{device_id="${deviceId}",role="encoder"} 42`,
			);
		} finally {
			socket.close();
		}
	});

	test("accepts the token as a query parameter too", async () => {
		const params = new URLSearchParams();
		params.set("token", projectAToken);
		const response = await fetch(`${baseUrl}/metrics?${params}`);
		expect(response.status).toBe(200);
		expect(await response.text()).toContain("ctrlirl_server_info{");
	});

	test("scopes the body to the presenting project", async () => {
		const a = await (await scrape(projectAToken)).text();
		const b = await (await scrape(projectBToken)).text();
		expect(a).toContain(deviceId);
		expect(a).not.toContain(deviceIdB);
		expect(b).not.toContain(deviceId);
		expect(b).not.toContain(deviceIdB);
	});

	test("a second device lands in its own project's scrape", async () => {
		const socket = await connectDevice(projectBToken, deviceIdB);
		try {
			socket.send(metricsFrame("relay", 7));
			let body = "";
			for (let i = 0; i < 40; i++) {
				body = await (await scrape(projectBToken)).text();
				if (body.includes(deviceIdB)) break;
				await Bun.sleep(50);
			}
			expect(body).toContain(
				`ctrlirl_test_total{device_id="${deviceIdB}",role="relay"} 7`,
			);
		} finally {
			socket.close();
		}
	});

	test("records request durations for served routes", async () => {
		// A plain page request must land in the server-native histogram
		// (labels render alphabetically, so match on the route label).
		expect((await fetch(`${baseUrl}/healthz`)).status).toBe(200);
		const body = await (await scrape(projectAToken)).text();
		expect(body).toMatch(
			/ctrlirl_server_request_duration_seconds_bucket\{[^}]*route="\/healthz"[^}]*\} [1-9]/,
		);
		expect(body).toMatch(
			/ctrlirl_server_request_duration_seconds_count\{[^}]*route="\/healthz"[^}]*\} [1-9]/,
		);
	});

	test("drops the device once it goes stale (TTL)", async () => {
		// Both devices are quiet now; after the TTL their samples vanish
		// while the server-native metrics remain.
		await Bun.sleep(STALE_MS + 700);
		const a = await (await scrape(projectAToken)).text();
		expect(a).toContain("ctrlirl_server_info{");
		expect(a).not.toContain(`device_id="${deviceId}"`);
	});
});
