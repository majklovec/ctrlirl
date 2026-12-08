-- Persistent statistics (statistics page): stream sessions, viewer samples
-- and chat messages. `stats_messages` carries a dedupe key on
-- (channel_id, external_id) so re-ingesting a message after a restart is
-- idempotent (every writer uses INSERT ... ON CONFLICT DO NOTHING).
-- Deliberate absences: no foreign key from messages/samples to streams (a
-- stream is metadata, not a constraint), no stored active-chatter or
-- message-rate aggregates (always derived from the raw rows).
CREATE TABLE IF NOT EXISTS stats_streams (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    ended_at INTEGER
);

CREATE INDEX IF NOT EXISTS stats_streams_channel
    ON stats_streams(channel_id, started_at);

CREATE TABLE IF NOT EXISTS stats_viewer_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL,
    stream_id INTEGER,
    ts INTEGER NOT NULL,
    count INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS stats_viewer_samples_channel_ts
    ON stats_viewer_samples(channel_id, ts);

CREATE TABLE IF NOT EXISTS stats_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id TEXT NOT NULL,
    stream_id INTEGER,
    external_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    ts INTEGER NOT NULL,
    body TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS stats_messages_dedupe
    ON stats_messages(channel_id, external_id);

CREATE INDEX IF NOT EXISTS stats_messages_channel_ts
    ON stats_messages(channel_id, ts);

CREATE INDEX IF NOT EXISTS stats_messages_channel_user
    ON stats_messages(channel_id, user_id);