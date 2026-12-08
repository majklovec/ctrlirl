/*
 * Stats repository unit tests: insert a handful of rows into a fresh
 * database and assert every read method returns the §5 payload shapes.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppDatabase, openDatabase } from "../server/core/db";
import {
	SANKEY_TOP_USERS,
	StatsRepository,
} from "../server/core/stats/repository";

const MINUTE = 60_000;
const channels = ["twitch:alice", "kick:bob"];

let dir: string;
let db: AppDatabase;
let repo: StatsRepository;
/** Align the seeded timestamps to whole buckets at minute and second scale. */
const base = Math.floor(Date.now() / (60 * MINUTE)) * 60 * MINUTE;

function seed(): void {
	// Streams: one closed, one currently open (per channel order).
	const closed = repo.openStream(channels[0]!, base - 2 * MINUTE);
	repo.closeStream(closed, base - 1 * MINUTE);
	const open = repo.openStream(channels[1]!, base - 1 * MINUTE);
	expect(repo.openStreamId(channels[0]!)).toBeNull();
	expect(repo.openStreamId(channels[1]!)).toBe(open);

	// Viewer samples: alice peaks at 10, bob at 4.
	for (const [ts, count] of [
		[base - 3 * MINUTE, 5],
		[base - 2 * MINUTE, 10],
		[base - 1 * MINUTE, 8],
	] as const)
		repo.recordViewers(channels[0]!, null, ts, count);
	repo.recordViewers(channels[1]!, open, base - 2 * MINUTE, 4);
	repo.recordViewers(channels[1]!, open, base - 1 * MINUTE, 2);

	// Messages: alice gets three senders in two minute buckets (u1 twice —
	// the second delivery is a re-ingest and must be deduped).
	const messages = [
		{ id: "a1", user: "u1", name: "One", ts: base - 3 * MINUTE },
		{ id: "a2", user: "u2", name: "Two", ts: base - 2 * MINUTE },
		{ id: "a3", user: "u1", name: "One", ts: base - 1 * MINUTE },
		{ id: "a1", user: "u1", name: "One", ts: base - 3 * MINUTE },
	] as const;
	for (const m of messages)
		repo.recordMessage({
			channelId: channels[0]!,
			streamId: null,
			externalId: m.id,
			userId: m.user,
			userName: m.name,
			ts: m.ts,
			body: `msg ${m.id}`,
		});
	// Bob: one message from a single sender.
	repo.recordMessage({
		channelId: channels[1]!,
		streamId: open,
		externalId: "b1",
		userId: "u9",
		userName: "Nine",
		ts: base - 2 * MINUTE,
		body: null,
	});
}

const range = { from: base - 10 * MINUTE, to: base + MINUTE };

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "ctrlirl-stats-"));
	db = await openDatabase(join(dir, "test.sqlite"));
	repo = new StatsRepository(db);
	seed();
});

afterEach(async () => {
	db.$client.close();
	await rm(dir, { recursive: true, force: true });
});

describe("StatsRepository", () => {
	test("message ingestion is idempotent on (channelId, externalId)", () => {
		const rows = db.$client
			.prepare("SELECT COUNT(*) AS n FROM stats_messages")
			.get() as { n: number };
		expect(rows.n).toBe(4); // 3 alice + 1 bob — the a1 re-delivery was dropped
	});

	test("viewerSeries returns raw samples oldest first", () => {
		const series = repo.viewerSeries(channels, range);
		expect(series).toHaveLength(5);
		expect(series[0]).toEqual({
			channelId: channels[0],
			ts: base - 3 * MINUTE,
			count: 5,
		});
		for (const point of series) expect(typeof point.ts).toBe("number");
	});

	test("activeChatterSeries counts distinct senders per minute bucket", () => {
		// Rows come out ordered by (channelId, bucket) — "kick:bob" first.
		const series = repo.activeChatterSeries(channels, range);
		expect(series).toEqual([
			{ channelId: channels[1], bucket: base - 2 * MINUTE, chatters: 1 },
			{ channelId: channels[0], bucket: base - 3 * MINUTE, chatters: 1 },
			{ channelId: channels[0], bucket: base - 2 * MINUTE, chatters: 1 },
			{ channelId: channels[0], bucket: base - 1 * MINUTE, chatters: 1 },
		]);
	});

	test("messageRateSeries counts messages per second bucket", () => {
		const series = repo.messageRateSeries(channels, range);
		expect(series).toEqual([
			{ channelId: channels[1], bucket: base - 2 * MINUTE, msgs: 1 },
			{ channelId: channels[0], bucket: base - 3 * MINUTE, msgs: 1 },
			{ channelId: channels[0], bucket: base - 2 * MINUTE, msgs: 1 },
			{ channelId: channels[0], bucket: base - 1 * MINUTE, msgs: 1 },
		]);
	});

	test("streamSummary reports totals, peak viewers and the latest stream", () => {
		// summary.channelId order follows the caller's channel list.
		const summary = repo.streamSummary(channels, range);
		expect(summary).toEqual([
			{
				channelId: channels[0],
				streamId: 1, // latest session, even though it is closed
				messages: 3,
				chatters: 2,
				peakViewers: 10,
			},
			{
				channelId: channels[1],
				streamId: repo.openStreamId(channels[1]),
				messages: 1,
				chatters: 1,
				peakViewers: 4,
			},
		]);
	});

	test("sankeyData builds user → channel links weighted by message count", () => {
		const sankey = repo.sankeyData(channels, range);
		const link = sankey.links.find(
			(l) => l.source === "user:u1" && l.target === channels[0],
		);
		expect(link?.value).toBe(2); // u1's two distinct messages
		const names = new Map(sankey.nodes.map((n) => [n.id, n.name]));
		expect(names.get("user:u1")).toBe("One");
		expect(names.get(channels[0]!)).toBe(channels[0]);
	});

	test("sankeyData caps users per channel at the top-N", () => {
		const channelId = "twitch:big";
		for (let i = 0; i < SANKEY_TOP_USERS + 5; i++)
			repo.recordMessage({
				channelId,
				streamId: null,
				externalId: `m${i}`,
				userId: `u${i}`,
				userName: `U${i}`,
				ts: base - 1 * MINUTE,
				body: null,
			});
		const sankey = repo.sankeyData([channelId], range);
		expect(sankey.links.filter((l) => l.target === channelId)).toHaveLength(
			SANKEY_TOP_USERS,
		);
	});

	test("empty channel sets return empty arrays, never null", () => {
		expect(repo.viewerSeries([], range)).toEqual([]);
		expect(repo.activeChatterSeries([], range)).toEqual([]);
		expect(repo.messageRateSeries([], range)).toEqual([]);
		expect(repo.streamSummary([], range)).toEqual([]);
		expect(repo.sankeyData([], range)).toEqual({ nodes: [], links: [] });
	});

	test("pruneViewerSamples drops only samples older than the cutoff", () => {
		// Cutoff inclusive: the two base-2min samples and alice's base-3min
		// sample go; the base-1min samples survive.
		const pruned = repo.pruneViewerSamples(base - 2 * MINUTE);
		expect(pruned).toBe(3);
		expect(repo.viewerSeries(channels, range)).toHaveLength(2);
	});
});
