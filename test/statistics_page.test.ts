/*
 * Statistics page integration test: boots the real control server against
 * a temp database, defines the two test channels on the test user's project
 * (the API reads them from the project's global channel definitions), seeds
 * two channels' worth of messages and viewer samples directly into SQLite,
 * and asserts GET /api/statistics serves the full payload. Then restarts the
 * server and re-reads — the persisted rows must survive the restart (the
 * point of the whole feature).
 */

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const projectRoot = join(import.meta.dir, "..");

const channels = ["twitch:seed-a", "kick:seed-b"] as const;
const minute = 60_000;

let tempDir: string;
let databasePath: string;
let storagePath: string;
let port: number;
let serverProcess: ReturnType<typeof Bun.spawn> | undefined;
let baseUrl: string;
let cookie: string;
let projectId: string;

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
			databasePath,
			"--storage",
			storagePath,
		],
		{ cwd: projectRoot, stdout: "ignore", stderr: "ignore" },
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
		`Control server did not start: ${
			lastError instanceof Error ? lastError.message : String(lastError)
		}`,
	);
}

async function stopServer(): Promise<void> {
	const child = serverProcess;
	serverProcess = undefined;
	if (!child) return;
	child.kill();
	await child.exited;
}

/** Write the seed rows into the server's database file with a second
 * connection (the schema comes from the server's own migration run). */
function seedDatabase(): void {
	const db = new Database(databasePath);
	const base = Math.floor(Date.now() / minute) * minute;
	db.transaction(() => {
		for (const [index, channelId] of channels.entries()) {
			const stream = db
				.prepare(
					"INSERT INTO stats_streams (channel_id, started_at, ended_at) VALUES (?, ?, NULL)",
				)
				.run(channelId, base - 10 * minute);
			const streamId = Number(stream.lastInsertRowid);
			for (let i = 0; i < 5; i++)
				db.prepare(
					"INSERT INTO stats_viewer_samples (channel_id, stream_id, ts, count) VALUES (?, ?, ?, ?)",
				).run(
					channelId,
					streamId,
					base - (5 - i) * minute,
					(index + 1) * (i + 1),
				);
			for (let i = 0; i < 10; i++)
				db.prepare(
					`INSERT INTO stats_messages
                        (channel_id, stream_id, external_id, user_id, user_name, ts, body)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
				).run(
					channelId,
					streamId,
					`m${i}`,
					`u${i % 4}`,
					`User${i % 4}`,
					base - (10 - i) * minute,
					`message ${i}`,
				);
		}
	})();
	db.close();
}

async function getStatistics(query = ""): Promise<Response> {
	return fetch(`${baseUrl}/api/statistics${query}`, {
		headers: { cookie },
	});
}

beforeAll(async () => {
	tempDir = await mkdtemp(join(tmpdir(), "ctrlirl-stats-page-"));
	databasePath = join(tempDir, "test.sqlite");
	storagePath = join(tempDir, "storage");
	port = await availablePort();
	await startServer();
	// Register + log in the first (invite-free) user.
	const registration = await fetch(`${baseUrl}/api/register`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			username: "stats-tester",
			password: "test-password-456",
		}),
	});
	expect(registration.status).toBe(201);
	const login = await fetch(`${baseUrl}/api/login`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			username: "stats-tester",
			password: "test-password-456",
		}),
	});
	expect(login.status).toBe(200);
	cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
	expect(cookie).not.toBe("");
	// The statistics API reads its channels from the project's global
	// channel definitions — create a project and define them on it.
	const created = await fetch(`${baseUrl}/api/projects`, {
		method: "POST",
		headers: { "content-type": "application/json", cookie },
		body: JSON.stringify({ name: "Stats Test" }),
	});
	expect(created.status).toBe(201);
	projectId = ((await created.json()).project as { id: string }).id;
	const channelSet = await fetch(
		`${baseUrl}/api/projects/${projectId}/channels`,
		{
			method: "PATCH",
			headers: { "content-type": "application/json", cookie },
			body: JSON.stringify({
				channels: [
					{ platform: "twitch", channel: "seed-a" },
					{ platform: "kick", channel: "seed-b" },
				],
			}),
		},
	);
	expect(channelSet.status).toBe(200);
	seedDatabase();
});

afterAll(async () => {
	await stopServer();
	await rm(tempDir, { recursive: true, force: true });
});

interface Payload {
	cards: {
		currentViewers: number;
		totalMessages: number;
		activeChatters: number;
		streamHours: number;
	};
	viewers: unknown[];
	chatters: unknown[];
	messageRate: unknown[];
	summary: Array<{ channelId: string; messages: number; peakViewers: number }>;
	sankey: { nodes: unknown[]; links: unknown[] };
}

interface CalendarPayload {
	year: number;
	days: Array<{ date: string; hours: number; streams: number }>;
	weeks: Array<{ weekIndex: number; daysStreamed: number }>;
}

const queryFor = () => {
	const to = (Math.floor(Date.now() / minute) + 1) * minute;
	const from = to - 24 * 60 * minute;
	return `?project=${projectId}&from=${from}&to=${to}`;
};

describe("statistics page API", () => {
	test("serves the full payload for seeded channels", async () => {
		const response = await getStatistics(queryFor());
		expect(response.status).toBe(200);
		const payload = (await response.json()) as Payload;
		// The headline cards cover the range: 20 seeded messages, four
		// distinct senders per channel (both channels reuse u0–u3) and the
		// two open streams that started ~10 minutes ago.
		expect(payload.cards.totalMessages).toBe(20);
		expect(payload.cards.activeChatters).toBe(4);
		expect(payload.cards.streamHours).toBeGreaterThan(0.3);
		expect(payload.cards.currentViewers).toBeGreaterThanOrEqual(0);
		// 2 channels × 5 samples.
		expect(payload.viewers).toHaveLength(10);
		// Messages land in distinct minute buckets: 10 per channel.
		expect(payload.messageRate).toHaveLength(20);
		expect(payload.chatters.length).toBeGreaterThan(0);
		expect(payload.summary).toHaveLength(2);
		expect(
			payload.summary.find((row) => row.channelId === channels[0])?.messages,
		).toBe(10);
		expect(payload.sankey.nodes.length).toBeGreaterThan(0);
		// Every ribbon goes straight from a chatter into a stream-day
		// column: 4 users × 2 channels (a day straddling midnight can add
		// extra day targets per channel, hence ≥ 8).
		const links = payload.sankey.links as { source: string; target: string }[];
		expect(links.length).toBeGreaterThanOrEqual(8);
		expect(links.every((l) => l.source.startsWith("user:"))).toBe(true);
		expect(links.every((l) => l.target.startsWith("day:"))).toBe(true);
		expect(new Set(links.map((l) => l.target)).size).toBeGreaterThan(0);
	});

	test("rejects a bad range and a project the user cannot read", async () => {
		const to = Date.now();
		const bad = await getStatistics(`?from=${to}&to=${to - minute}`);
		expect(bad.status).toBe(400);
		// A project id the user is not a member of (and has no role in) 403s.
		const forbidden = await getStatistics(`?project=nonexistent-project`);
		expect(forbidden.status).toBeGreaterThanOrEqual(400);
	});

	test("serves the calendar payload for the seeded streams", async () => {
		const year = new Date().getFullYear();
		const response = await fetch(
			`${baseUrl}/api/statistics/calendar?project=${projectId}&year=${year}`,
			{ headers: { cookie } },
		);
		expect(response.status).toBe(200);
		const payload = (await response.json()) as CalendarPayload;
		expect(payload.year).toBe(year);
		// The seed opens one still-open stream per channel, started 10 min ago.
		expect(payload.days.length).toBeGreaterThan(0);
		for (const day of payload.days) {
			expect(day.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
			expect(day.hours).toBeGreaterThan(0);
			expect(day.streams).toBeGreaterThanOrEqual(1);
		}
		// Zero-days are omitted and weeks below the threshold are absent.
		for (const week of payload.weeks)
			expect(week.daysStreamed).toBeGreaterThanOrEqual(4);
	});

	test("calendar 404s for a project the user cannot read", async () => {
		const response = await fetch(
			`${baseUrl}/api/statistics/calendar?project=nonexistent-project`,
			{ headers: { cookie } },
		);
		expect(response.status).toBe(404);
	});

	test("records survive a server restart", async () => {
		await stopServer();
		port = await availablePort();
		await startServer();
		// The new process has its own session; log in again.
		const login = await fetch(`${baseUrl}/api/login`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				username: "stats-tester",
				password: "test-password-456",
			}),
		});
		expect(login.status).toBe(200);
		cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
		const response = await getStatistics(queryFor());
		expect(response.status).toBe(200);
		const payload = (await response.json()) as Payload;
		expect(payload.viewers).toHaveLength(10);
		expect(payload.messageRate).toHaveLength(20);
	});
});
