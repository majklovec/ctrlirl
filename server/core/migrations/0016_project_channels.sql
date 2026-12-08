-- Project-global chat channel definitions: one ordered list of
-- `{platform, channel}` rows per project. Every channel widget (chat,
-- chatters, lastchatters, stats) and every chat-driven overlay element
-- (chat, featured) reads this list instead of carrying its own channel
-- config, so a channel is defined exactly once per project.

CREATE TABLE project_channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    channel TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX project_channels_project
    ON project_channels(project_id, position);