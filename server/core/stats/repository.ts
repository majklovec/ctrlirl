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

/** Cap the per-channel user nodes of the Sankey diagram (top users only). */
export const SANKEY_TOP_USERS = 20;

/** How many days of raw viewer samples are kept (messages are never pruned).*/
export const VIEWER_SAMPLE_RETENTION_DAYS = 30;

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
			.where(
				and(
					inArray(statsViewerSamples.channelId, [...channelIds]),
					gte(statsViewerSamples.ts, range.from),
					lte(statsViewerSamples.ts, range.to),
				),
			)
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
		const inRange = and(
			gte(statsMessages.ts, range.from),
			lte(statsMessages.ts, range.to),
		);
		const messageRows = this.#db
			.select({
				channelId: statsMessages.channelId,
				messages: sql<number>`COUNT(*)`,
				chatters: sql<number>`COUNT(DISTINCT ${statsMessages.userId})`,
			})
			.from(statsMessages)
			.where(and(inArray(statsMessages.channelId, [...channelIds]), inRange))
			.groupBy(statsMessages.channelId)
			.all();
		const viewerRows = this.#db
			.select({
				channelId: statsViewerSamples.channelId,
				peakViewers: sql<number>`MAX(${statsViewerSamples.count})`,
			})
			.from(statsViewerSamples)
			.where(
				and(
					inArray(statsViewerSamples.channelId, [...channelIds]),
					gte(statsViewerSamples.ts, range.from),
					lte(statsViewerSamples.ts, range.to),
				),
			)
			.groupBy(statsViewerSamples.channelId)
			.all();
		const streamRows = this.#db
			.select({
				channelId: statsStreams.channelId,
				id: statsStreams.id,
			})
			.from(statsStreams)
			.where(
				and(
					inArray(statsStreams.channelId, [...channelIds]),
					lte(statsStreams.startedAt, range.to),
				),
			)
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

	/** Users → channels ribbons weighted by message count, capped at the
	 * top `SANKEY_TOP_USERS` users per channel. */
	sankeyData(channelIds: readonly string[], range: StatsRange): SankeyData {
		if (!channelIds.length) return { nodes: [], links: [] };
		const rows = this.#db
			.select({
				channelId: statsMessages.channelId,
				userId: statsMessages.userId,
				userName: sql<string>`MAX(${statsMessages.userName})`,
				count: sql<number>`COUNT(*)`,
			})
			.from(statsMessages)
			.where(
				and(
					inArray(statsMessages.channelId, [...channelIds]),
					gte(statsMessages.ts, range.from),
					lte(statsMessages.ts, range.to),
				),
			)
			.groupBy(statsMessages.channelId, statsMessages.userId)
			.orderBy(sql`COUNT(*) DESC`)
			.all();

		const nodes: SankeyNode[] = [];
		const seenNodes = new Map<string, SankeyNode>();
		const addNode = (node: SankeyNode): void => {
			if (!seenNodes.has(node.id)) {
				seenNodes.set(node.id, node);
				nodes.push(node);
			}
		};
		const links: SankeyLink[] = [];
		let keptPerChannel = 0;
		let previousChannel = "";
		for (const row of rows) {
			if (row.channelId !== previousChannel) {
				previousChannel = row.channelId;
				keptPerChannel = 0;
				addNode({ id: row.channelId, name: row.channelId });
			}
			if (keptPerChannel >= SANKEY_TOP_USERS) continue;
			keptPerChannel++;
			const userNode: SankeyNode = {
				id: `user:${row.userId}`,
				name: row.userName,
			};
			addNode(userNode);
			links.push({
				source: userNode.id,
				target: row.channelId,
				value: row.count,
			});
		}
		return { nodes, links };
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
			.where(
				and(
					inArray(statsMessages.channelId, [...channelIds]),
					gte(statsMessages.ts, range.from),
					lte(statsMessages.ts, range.to),
				),
			)
			.groupBy(statsMessages.channelId, bucket)
			.orderBy(statsMessages.channelId, bucket)
			.all();
	}
}
