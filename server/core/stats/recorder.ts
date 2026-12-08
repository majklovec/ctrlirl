/*
 * The statistics recorder — the write side that turns live feeds into
 * persisted rows. It owns the only in-memory state of the stats design: the
 * `channelId → open stream id` map (losing it on restart is correct — a
 * restart opens a new stream).
 *
 * The platforms emit no `stream.online` / `stream.offline` events, so the
 * stream lifecycle follows the plan's lazy fallback, refined by the viewer
 * poll: a stream opens when a channel first reports `isLive` (or first
 * delivers a chat message with no stream yet — lazy creation) and closes
 * when the next poll reports the channel offline.
 */
import type { ChatLive } from "../../../shared/channel_providers/types";
import type { AppDatabase } from "../db";
import { StatsRepository, VIEWER_SAMPLE_RETENTION_DAYS } from "./repository";

/** The recorder's view of one viewer poll (the platform stats shape). */
export interface ViewerPoll {
	isLive: boolean;
	viewers: number;
}

export class StatsRecorder {
	#repo: StatsRepository;
	#db: AppDatabase;
	/** Open stream session per channel spec (the design's only state). */
	#streams = new Map<string, number>();

	constructor(db: AppDatabase) {
		this.#db = db;
		this.#repo = new StatsRepository(db);
		// Warm the map from the persisted streams still marked open.
		for (const row of this.#repo.openStreamSpecs())
			this.#streams.set(row.channelId, row.id);
	}

	get repository(): StatsRepository {
		return this.#repo;
	}

	/** The channel's open stream id, if it has one. */
	streamIdFor(channelId: string): number | null {
		return this.#streams.get(channelId) ?? null;
	}

	/** Record one viewer poll: drives the stream lifecycle and stores the
	 * sample (offline polls keep the count as 0 — the chart shows the dip). */
	recordViewers(channelId: string, poll: ViewerPoll, ts = Date.now()): void {
		let streamId = this.#streams.get(channelId) ?? null;
		if (poll.isLive && streamId === null) {
			streamId = this.#repo.openStream(channelId, ts);
			this.#streams.set(channelId, streamId);
		} else if (!poll.isLive && streamId !== null) {
			this.#repo.closeStream(streamId, ts);
			this.#streams.delete(channelId);
			streamId = null;
		}
		this.#repo.recordViewers(
			channelId,
			streamId,
			ts,
			poll.isLive ? poll.viewers : 0,
		);
	}

	/** Record one delivered chat message (deduped downstream on
	 * `(channelId, externalId)`). Platforms expose no stable user ids — the
	 * lowercased username is the dedupe key. A message for a channel without
	 * an open stream lazily opens one (no stream-online events exist). */
	recordMessage(channelId: string, line: ChatLive): void {
		const userName = (line.username ?? "").trim();
		if (!userName) return;
		let streamId = this.#streams.get(channelId) ?? null;
		if (streamId === null) {
			streamId = this.#repo.openStream(channelId, line.ts ?? Date.now());
			this.#streams.set(channelId, streamId);
		}
		this.#repo.recordMessage({
			channelId,
			streamId,
			externalId: String(line.id),
			userId: userName.toLowerCase(),
			userName,
			ts: line.ts ?? Date.now(),
			body: line.text ?? null,
		});
	}

	/** Drop viewer samples past the retention window (boot maintenance;
	 * messages are never deleted). */
	pruneOldSamples(): void {
		const cutoff =
			Date.now() - VIEWER_SAMPLE_RETENTION_DAYS * 24 * 60 * 60 * 1000;
		this.#repo.pruneViewerSamples(cutoff);
	}
}
