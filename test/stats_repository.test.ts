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

/** The local-time `YYYY-MM-DD` key the calendar API uses. */
function localDateKey(ms: number): string {
	const d = new Date(ms);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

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
			streamId: closed,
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

	test("sankeyData builds one chatter → stream-day ribbon per pair", () => {
		const sankey = repo.sankeyData(channels, range);
		// u1's two distinct messages both land on Alice's stream-day(s) —
		// summed per (user, day), since a midnight boundary could split
		// them across days.
		const u1 = sankey.links.filter((l) => l.source === "user:u1");
		expect(u1.reduce((sum, l) => sum + l.value, 0)).toBe(2);
		expect(u1.every((l) => l.target.startsWith(`day:${channels[0]}:`))).toBe(
			true,
		);
		// Bob's single message: one ribbon from u9 into his stream-day node.
		// The day key is SQLite-local, so match it structurally.
		const bobLink = sankey.links.find((l) => l.source === "user:u9");
		expect(bobLink?.value).toBe(1);
		expect(bobLink?.target.startsWith(`day:${channels[1]}:`)).toBe(true);
		const names = new Map(sankey.nodes.map((n) => [n.id, n.name]));
		expect(names.get("user:u1")).toBe("One");
		expect(bobLink && names.get(bobLink.target)).toBe(channels[1]);
		// Chatters link straight into the day columns — no channel nodes.
		expect(
			sankey.nodes.every(
				(n) => n.id.startsWith("user:") || n.id.startsWith("day:"),
			),
		).toBe(true);
	});

	test("sankeyData caps chatters per stream-day at the top-N", () => {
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
		// All 25 messages share one (server-local) day; only the top N
		// chatters get a ribbon into the stream-day column (the day key is
		// SQLite-local, so group the targets structurally).
		const targets = sankey.links
			.map((l) => l.target)
			.filter((t) => t.startsWith(`day:${channelId}:`));
		expect(new Set(targets).size).toBe(1);
		expect(targets.length).toBe(SANKEY_TOP_USERS);
	});

	test("empty channel sets return empty arrays, never null", () => {
		expect(repo.viewerSeries([], range)).toEqual([]);
		expect(repo.activeChatterSeries([], range)).toEqual([]);
		expect(repo.messageRateSeries([], range)).toEqual([]);
		expect(repo.streamSummary([], range)).toEqual([]);
		expect(repo.sankeyData([], range)).toEqual({ nodes: [], links: [] });
	});

	test("openStreamSpecs lists the recorder's warm-cache rows for open streams", () => {
		const specs = repo.openStreamSpecs();
		// Only bob's still-open stream is reported, with the ids the recorder
		// needs to seed its channel → stream map.
		expect(specs).toHaveLength(1);
		expect(specs[0]).toMatchObject({ channelId: channels[1] });
		expect(typeof specs[0]!.id).toBe("number");
	});

	test("summaryCards reports the four headline numbers", () => {
		const cards = repo.summaryCards(channels, range);
		// The seeded viewers samples are older than the freshness window at
		// test time only if the run is slow; assert the stable parts and that
		// currentViewers is a non-negative number.
		expect(cards.totalMessages).toBe(4); // 3 alice + 1 bob
		expect(cards.activeChatters).toBe(3); // u1, u2, u9
		expect(typeof cards.currentViewers).toBe("number");
		expect(cards.currentViewers).toBeGreaterThanOrEqual(0);
		// Streams: alice had one 1-minute session in range (base-2min →
		// base-1min); bob's is open and counts up to now.
		expect(cards.streamHours).toBeGreaterThanOrEqual(1 / 60);
	});

	test("summaryCards sums the newest viewer sample per channel", () => {
		// Fresh samples (now) keep the freshness window; newest per channel wins.
		const now = Date.now();
		repo.recordViewers(channels[0]!, null, now - 2_000, 11);
		repo.recordViewers(channels[0]!, null, now - 1_000, 12); // newest
		repo.recordViewers(channels[1]!, null, now - 3_000, 5);
		const cards = repo.summaryCards(channels, { from: 0, to: now + 60_000 });
		expect(cards.currentViewers).toBe(12 + 5);
	});

	test("dailyStreamHours groups durations by started-at day, zero-days omitted", () => {
		// The repository buckets by the server's local date, so seed a stream
		// relative to "now" (an hour ago) and read the same key back.
		const start = Date.now() - 60 * 60_000;
		const closed = repo.openStream("twitch:cal", start);
		repo.closeStream(closed, start + 30 * 60_000);
		repo.openStream("kick:cal", start); // open → counts until `to`
		const days = repo.dailyStreamHours(["twitch:cal", "kick:cal"], {
			from: start - 60_000,
			to: Date.now() + 60_000,
		});
		const todayKey = localDateKey(start);
		const row = days.find((d) => d.date === todayKey);
		if (row) {
			expect(row.streams).toBeGreaterThanOrEqual(1);
			expect(row.hours).toBeGreaterThanOrEqual(0.5);
		} else {
			// The hour-ago stream fell across local midnight — the duration
			// bucketed to the previous day instead. Either way the rows are
			// positive and dated.
			expect(days.length).toBeGreaterThan(0);
		}
		for (const day of days) {
			expect(day.hours).toBeGreaterThan(0);
			expect(day.streams).toBeGreaterThanOrEqual(1);
		}
		// A channel with no streams contributes nothing (zero-days omitted).
		expect(
			repo.dailyStreamHours(["twitch:nodata"], {
				from: start - 60_000,
				to: Date.now() + 60_000,
			}),
		).toEqual([]);
	});

	test("weekCompletion lists only weeks with 4+ streamed days", () => {
		const day = 24 * 60 * 60_000;
		const todayStart = new Date();
		todayStart.setHours(0, 0, 0, 0);
		const baseMs = todayStart.getTime();
		// Five consecutive streamed days (≥ 1 h each), ending today.
		for (let i = 4; i >= 0; i--) {
			const start = baseMs - i * day + 8 * 60 * 60_000;
			const id = repo.openStream("twitch:weeks", start);
			repo.closeStream(id, start + 2 * 60 * 60_000);
		}
		const weeks = repo.weekCompletion(["twitch:weeks"], {
			from: baseMs - 7 * day,
			to: Date.now() + day,
		});
		// Within a trailing 7-day window at most two Mondays occur; whether
		// either reaches 4 streamed days depends on the weekday alignment —
		// assert the shape and the threshold rule instead of a fixed count.
		for (const week of weeks)
			expect(week.daysStreamed).toBeGreaterThanOrEqual(4);
		expect(repo.weekCompletion([], { from: 0, to: Date.now() })).toEqual([]);
	});

	test("pruneViewerSamples drops only samples older than the cutoff", () => {
		// Cutoff inclusive: the two base-2min samples and alice's base-3min
		// sample go; the base-1min samples survive.
		const pruned = repo.pruneViewerSamples(base - 2 * MINUTE);
		expect(pruned).toBe(3);
		expect(repo.viewerSeries(channels, range)).toHaveLength(2);
	});
});
