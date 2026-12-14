/*
 * The statistics repository — every read and write against the stats tables
 * (`stats_streams`, `stats_viewer_samples`, `stats_messages`, migration
 * 0016). The statistics page backend and the persistence recorder are the
 * only callers; grouping/aggregation lives here so no page-level code
 * hand-rolls SQL.
 *
 * Conventions (see migration 0016):
 *  - `channelId` is a channel spec, `<platform>:<channel>`, the vocabulary
 *    the channel providers use.
 *  - `streamId` is nullable everywhere: samples/messages recorded without a
 *    live stream still land.
 *  - Message writes dedupe on `(channelId, externalId)` (ON CONFLICT DO
 *    NOTHING), so re-ingesting after a restart is a no-op.
 *  - Active chatters and message rates are never stored — always derived
 *    with COUNT(DISTINCT …) / GROUP BY buckets from the raw rows.
 */
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import type { AppDatabase } from "../db";
import { statsMessages, statsStreams, statsViewerSamples } from "../schema";

/** Inclusive time range in epoch milliseconds. */
export interface StatsRange {
	from: number;
	to: number;
}

/** One chat message as the recorder receives it from a provider. */
export interface StatsMessageInput {
	channelId: string;
	streamId: number | null;
	externalId: string;
	userId: string;
	userName: string;
	ts: number;
	body: string | null;
}

/** §5 wire shapes — the /api/statistics payload pieces. */
export interface ViewerPoint {
	channelId: string;
	ts: number;
	count: number;
}
export interface ChatterPoint {
	channelId: string;
	bucket: number;
	chatters: number;
}
export interface MessageRatePoint {
	channelId: string;
	bucket: number;
	msgs: number;
}
export interface StreamSummaryRow {
	channelId: string;
	streamId: number | null;
	messages: number;
	chatters: number;
	peakViewers: number;
}
export interface SankeyNode {
	id: string;
	name: string;
}
export interface SankeyLink {
	source: string;
	target: string;
	value: number;
}
export interface SankeyData {
	nodes: SankeyNode[];
	links: SankeyLink[];
}
export interface StreamSummaryCardValues {
	currentViewers: number;
	totalMessages: number;
	activeChatters: number;
	streamHours: number;
}
/** One calendar day. `date` is `YYYY-MM-DD` in the server's local time;
 * days without streams are omitted from the payload. */
export interface CalendarDay {
	date: string;
	/** Total stream hours across the selected channels (2 decimal places). */
	hours: number;
	streams: number;
}
/** One calendar week (Monday-based). A week counts as completed when the
 * user streamed at least one hour on 4 or more of its days. */
export interface CalendarWeek {
	weekIndex: number;
	daysStreamed: number;
}

/** Cap the per-stream user nodes of the Sankey diagram (top users only). */
export const SANKEY_TOP_USERS = 20;

/** How many days of raw viewer samples are kept (messages are never pruned).*/
export const VIEWER_SAMPLE_RETENTION_DAYS = 30;

/** One hour, in milliseconds. */
const HOUR_MS = 3_600_000;
/** Viewer samples older than this are stale — `currentViewers` ignores a
 * channel whose newest sample is older (it stopped reporting mid-range). */
const CURRENT_VIEWER_STALE_MS = 3 * 60_000;

/** Milliseconds as hours, rounded to two decimals. */
const toHours = (ms: number): number => Math.round((ms / HOUR_MS) * 100) / 100;

/** The messages of the given channels inside the range. */
const messagesIn = (channelIds: readonly string[], range: StatsRange) =>
	and(
		inArray(statsMessages.channelId, [...channelIds]),
		gte(statsMessages.ts, range.from),
		lte(statsMessages.ts, range.to),
	);

/** The viewer samples of the given channels inside the range. */
const samplesIn = (channelIds: readonly string[], range: StatsRange) =>
	and(
		inArray(statsViewerSamples.channelId, [...channelIds]),
		gte(statsViewerSamples.ts, range.from),
		lte(statsViewerSamples.ts, range.to),
	);

/** The streams of the given channels that started before the range ends. */
const streamsStartedBy = (channelIds: readonly string[], range: StatsRange) =>
	and(
		inArray(statsStreams.channelId, [...channelIds]),
		lte(statsStreams.startedAt, range.to),
	);

/** The ids as a comma-separated list of bound parameters, for a raw `IN (…)`. */
const idList = (ids: readonly string[]) =>
	sql.join(
		ids.map((id) => sql`${id}`),
		sql`, `,
	);

export class StatsRepository {
	#db: AppDatabase;

	constructor(db: AppDatabase) {
		this.#db = db;
	}

	// ------------------------------------------------------------ writes

	/** Insert one viewer-count sample (no dedupe — samples are observations). */
	recordViewers(
		channelId: string,
		streamId: number | null,
		ts: number,
		count: number,
	): void {
		this.#db
			.insert(statsViewerSamples)
			.values({ channelId, streamId, ts, count })
			.run();
	}

	/** Insert one chat message, ignoring a re-delivery of the same
	 * `(channelId, externalId)` (restart-safe idempotent ingestion). */
	recordMessage(message: StatsMessageInput): void {
		this.#db
			.insert(statsMessages)
			.values(message)
			.onConflictDoNothing({
				target: [statsMessages.channelId, statsMessages.externalId],
			})
			.run();
	}

	/** Open a stream session; returns its id. */
	openStream(channelId: string, startedAt: number): number {
		const row = this.#db
			.insert(statsStreams)
			.values({ channelId, startedAt, endedAt: null })
			.returning({ id: statsStreams.id })
			.get();
		if (!row) throw new Error("openStream returned no id");
		return row.id;
	}

	/** Close an open stream session. */
	closeStream(streamId: number, endedAt: number): void {
		this.#db
			.update(statsStreams)
			.set({ endedAt })
			.where(eq(statsStreams.id, streamId))
			.run();
	}

	/** The id of the channel's still-open stream (`ended_at IS NULL`), if any. */
	openStreamId(channelId: string): number | null {
		const row = this.#db
			.select({ id: statsStreams.id })
			.from(statsStreams)
			.where(
				and(
					eq(statsStreams.channelId, channelId),
					isNull(statsStreams.endedAt),
				),
			)
			.orderBy(sql`${statsStreams.startedAt} DESC`)
			.limit(1)
			.get();
		return row ? row.id : null;
	}

	/** Every still-open stream session (`ended_at IS NULL`) — the recorder
	 * warms its channel → stream map with these at boot. */
	openStreamSpecs(): Array<{ id: number; channelId: string }> {
		return this.#db
			.select({ id: statsStreams.id, channelId: statsStreams.channelId })
			.from(statsStreams)
			.where(isNull(statsStreams.endedAt))
			.all();
	}

	/** Delete viewer samples older than the retention window (the nightly
	 * maintenance the recorder runs at boot; messages are never deleted). */
	pruneViewerSamples(before: number): number {
		const rows = this.#db
			.delete(statsViewerSamples)
			.where(lte(statsViewerSamples.ts, before))
			.returning({ id: statsViewerSamples.id })
			.all() as unknown[];
		return rows.length;
	}

	// ------------------------------------------------------------- reads

	/** Raw viewer samples of the range, oldest first per channel. */
	viewerSeries(
		channelIds: readonly string[],
		range: StatsRange,
	): ViewerPoint[] {
		if (!channelIds.length) return [];
		return this.#db
			.select({
				channelId: statsViewerSamples.channelId,
				ts: statsViewerSamples.ts,
				count: statsViewerSamples.count,
			})
			.from(statsViewerSamples)
			.where(samplesIn(channelIds, range))
			.orderBy(statsViewerSamples.ts)
			.all();
	}

	/** Distinct senders per `(channelId, bucketMs)` bucket of the range. */
	activeChatterSeries(
		channelIds: readonly string[],
		range: StatsRange,
		bucketMs = 60_000,
	): ChatterPoint[] {
		return this.#messageBuckets(channelIds, range, bucketMs).map((row) => ({
			channelId: row.channelId,
			bucket: row.bucket,
			chatters: row.chatters,
		}));
	}

	/** Message count per `(channelId, bucketMs)` bucket of the range. */
	messageRateSeries(
		channelIds: readonly string[],
		range: StatsRange,
		bucketMs = 1_000,
	): MessageRatePoint[] {
		return this.#messageBuckets(channelIds, range, bucketMs).map((row) => ({
			channelId: row.channelId,
			bucket: row.bucket,
			msgs: row.msgs,
		}));
	}

	/** One row per channel for the range: message count, distinct chatters,
	 * peak viewer count and the channel's most recent stream id (nullable). */
	streamSummary(
		channelIds: readonly string[],
		range: StatsRange,
	): StreamSummaryRow[] {
		if (!channelIds.length) return [];
		const messageRows = this.#db
			.select({
				channelId: statsMessages.channelId,
				messages: sql<number>`COUNT(*)`,
				chatters: sql<number>`COUNT(DISTINCT ${statsMessages.userId})`,
			})
			.from(statsMessages)
			.where(messagesIn(channelIds, range))
			.groupBy(statsMessages.channelId)
			.all();
		const viewerRows = this.#db
			.select({
				channelId: statsViewerSamples.channelId,
				peakViewers: sql<number>`MAX(${statsViewerSamples.count})`,
			})
			.from(statsViewerSamples)
			.where(samplesIn(channelIds, range))
			.groupBy(statsViewerSamples.channelId)
			.all();
		const streamRows = this.#db
			.select({
				channelId: statsStreams.channelId,
				id: statsStreams.id,
			})
			.from(statsStreams)
			.where(streamsStartedBy(channelIds, range))
			.orderBy(sql`${statsStreams.startedAt} DESC`)
			.all();

		const byChannel = new Map<string, StreamSummaryRow>();
		for (const channelId of channelIds)
			byChannel.set(channelId, {
				channelId,
				streamId: null,
				messages: 0,
				chatters: 0,
				peakViewers: 0,
			});
		for (const row of messageRows) {
			const entry = byChannel.get(row.channelId);
			if (entry) {
				entry.messages = row.messages;
				entry.chatters = row.chatters;
			}
		}
		for (const row of viewerRows) {
			const entry = byChannel.get(row.channelId);
			if (entry) entry.peakViewers = row.peakViewers;
		}
		// Newest-first: first hit per channel wins.
		for (const row of streamRows) {
			const entry = byChannel.get(row.channelId);
			if (entry && entry.streamId === null) entry.streamId = row.id;
		}
		return [...byChannel.values()];
	}

	/** Chatters per stream-day, weighted by message count: one `user:*`
	 * node per chatter linked to one `day:<channel>:*` node per stream-day
	 * they chattered on (the day is the server-local `YYYY-MM-DD`, the UI
	 * localizes the label), capped at the top `SANKEY_TOP_USERS` chatters
	 * per stream-day. The UI lays one Sankey column out per stream-day. */
	sankeyData(channelIds: readonly string[], range: StatsRange): SankeyData {
		if (!channelIds.length) return { nodes: [], links: [] };
		const day = sql<string>`date(${statsMessages.ts} / 1000, 'unixepoch', 'localtime')`;
		const rows = this.#db
			.select({
				channelId: statsMessages.channelId,
				day,
				userId: statsMessages.userId,
				userName: sql<string>`MAX(${statsMessages.userName})`,
				count: sql<number>`COUNT(*)`,
			})
			.from(statsMessages)
			.where(messagesIn(channelIds, range))
			// Newest day first, top chatters within each day first — the
			// running cap then keeps the true top N per stream-day.
			.orderBy(sql`${day} DESC, COUNT(*) DESC`)
			.groupBy(statsMessages.channelId, day, statsMessages.userId)
			.all();

		const nodes: SankeyNode[] = [];
		const seenNodes = new Map<string, SankeyNode>();
		const addNode = (node: SankeyNode): void => {
			if (!seenNodes.has(node.id)) {
				seenNodes.set(node.id, node);
				nodes.push(node);
			}
		};
		// One ribbon per (chatter, stream-day) — a user chatting on a stream
		// over several channel rows of the same day gets one summed link
		// per day node, so the top-N cap trims chatters, not duplicates.
		const userDayLinks = new Map<string, SankeyLink>();
		let keptPerDay = 0;
		let previousDay = "";
		for (const row of rows) {
			const dayId = `day:${row.channelId}:${row.day}`;
			if (dayId !== previousDay) {
				previousDay = dayId;
				keptPerDay = 0;
				addNode({ id: dayId, name: row.channelId });
			}
			if (keptPerDay >= SANKEY_TOP_USERS) continue;
			keptPerDay++;
			const userId = `user:${row.userId}`;
			addNode({ id: userId, name: row.userName });
			const key = `${userId}\n${dayId}`;
			const link = userDayLinks.get(key);
			if (link) link.value += row.count;
			else
				userDayLinks.set(key, {
					source: userId,
					target: dayId,
					value: row.count,
				});
		}
		return { nodes, links: [...userDayLinks.values()] };
	}

	/** The four headline numbers of the range: latest viewer sample per
	 * channel, total messages, distinct chatters and total stream hours. */
	summaryCards(
		channelIds: readonly string[],
		range: StatsRange,
	): StreamSummaryCardValues {
		if (!channelIds.length)
			return {
				currentViewers: 0,
				totalMessages: 0,
				activeChatters: 0,
				streamHours: 0,
			};
		// One sample per channel answers "who is on air now" — the newest
		// sample per channel from a newest-first scan.
		const viewerRows = this.#db
			.select({
				channelId: statsViewerSamples.channelId,
				count: statsViewerSamples.count,
			})
			.from(statsViewerSamples)
			.where(
				and(
					samplesIn(channelIds, range),
					gte(statsViewerSamples.ts, range.to - CURRENT_VIEWER_STALE_MS),
				),
			)
			.orderBy(sql`${statsViewerSamples.ts} DESC`)
			.all();
		const seenChannels = new Set<string>();
		let viewers = 0;
		for (const row of viewerRows) {
			if (seenChannels.has(row.channelId)) continue;
			seenChannels.add(row.channelId);
			viewers += row.count;
		}
		const messageStats = this.#db
			.select({
				messages: sql<number>`COUNT(*)`,
				chatters: sql<number>`COUNT(DISTINCT ${statsMessages.userId})`,
			})
			.from(statsMessages)
			.where(messagesIn(channelIds, range))
			.get();
		const streamRows = this.#db
			.select({
				startedAt: statsStreams.startedAt,
				endedAt: statsStreams.endedAt,
			})
			.from(statsStreams)
			.where(streamsStartedBy(channelIds, range))
			.all();
		let streamMs = 0;
		const now = Date.now();
		for (const row of streamRows) {
			const from = Math.max(row.startedAt, range.from);
			const to = Math.min(row.endedAt ?? now, range.to);
			if (to > from) streamMs += to - from;
		}
		return {
			currentViewers: viewers,
			totalMessages: messageStats?.messages ?? 0,
			activeChatters: messageStats?.chatters ?? 0,
			streamHours: toHours(streamMs),
		};
	}

	/** Daily stream durations of the range for the streaming calendar —
	 * whole stream duration assigned to the `started_at` day (v1 rule; see
	 * the handoff's known risks), summed across the selected channels.
	 * Days without streams are omitted. Ongoing streams count until `range.to`. */
	dailyStreamHours(
		channelIds: readonly string[],
		range: StatsRange,
	): CalendarDay[] {
		if (!channelIds.length) return [];
		const now = Date.now();
		const rows = this.#db.all<{
			date: string;
			ms: number;
			streams: number;
		}>(sql`
				SELECT date(started_at / 1000, 'unixepoch', 'localtime') AS date,
				       SUM(MIN(COALESCE(ended_at, ${now}), ${range.to})
						   - MAX(started_at, ${range.from})) AS ms,
				       COUNT(*) AS streams
				FROM stats_streams
				WHERE channel_id IN (${idList(channelIds)})
				  AND started_at <= ${range.to}
				  AND ${range.from} < COALESCE(ended_at, ${now})
				GROUP BY date
				ORDER BY date
			`);
		return rows
			.filter((row) => row.ms > 0)
			.map((row) => ({
				date: row.date,
				hours: toHours(row.ms),
				streams: row.streams,
			}));
	}

	/** Which weeks of the range completed — a week counts when the user
	 * streamed at least one hour on at least 4 of its days (the calendar's
	 * bottom circles). Derived from the raw streams in local time; the
	 * `weekIndex` is the stream-day's Monday, matching `CalendarDay.date`. */
	weekCompletion(
		channelIds: readonly string[],
		range: StatsRange,
	): CalendarWeek[] {
		if (!channelIds.length) return [];
		const rows = this.#db.all<{ monday: number; days: number }>(sql`
				SELECT monday AS monday, COUNT(*) AS days FROM (
					SELECT
						(strftime('%s', date(started_at / 1000, 'unixepoch', 'localtime',
							'weekday 1', '-7 days')) * 1000) AS monday,
						date(started_at / 1000, 'unixepoch', 'localtime') AS day
					FROM stats_streams
					WHERE channel_id IN (${idList(channelIds)})
					  AND started_at <= ${range.to}
					  AND started_at >= ${range.from}
					GROUP BY day
				)
				GROUP BY monday
				ORDER BY monday
			`);
		return rows
			.filter((row) => row.days >= 4)
			.map((row) => ({
				weekIndex: row.monday,
				daysStreamed: row.days,
			}));
	}

	// ------------------------------------------------------------ helpers

	/** Shared bucketing for the two time series over `stats_messages`:
	 * distinct senders and raw message count per `(channelId, bucket)` — one
	 * scan feeds both callers. */
	#messageBuckets(
		channelIds: readonly string[],
		range: StatsRange,
		bucketMs: number,
	): Array<{
		channelId: string;
		bucket: number;
		chatters: number;
		msgs: number;
	}> {
		if (!channelIds.length) return [];
		const bucket = sql<number>`(${statsMessages.ts} / ${bucketMs}) * ${bucketMs}`;
		return this.#db
			.select({
				channelId: statsMessages.channelId,
				bucket,
				chatters: sql<number>`COUNT(DISTINCT ${statsMessages.userId})`,
				msgs: sql<number>`COUNT(*)`,
			})
			.from(statsMessages)
			.where(messagesIn(channelIds, range))
			.groupBy(statsMessages.channelId, bucket)
			.orderBy(statsMessages.channelId, bucket)
			.all();
	}
}
