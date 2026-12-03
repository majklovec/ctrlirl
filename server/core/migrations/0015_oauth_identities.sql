-- OAuth sign-in identities (Kick / Apple / Google / Twitch).
--
-- One row per (provider, provider user id) linked to a `users` row; the
-- split table keeps account linking (multiple providers per account)
-- possible later without a migration.
CREATE TABLE IF NOT EXISTS oauth_identities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider TEXT NOT NULL,
    provider_user_id TEXT NOT NULL,
    email TEXT,
    display_name TEXT,
    avatar_url TEXT,
    raw_profile TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX IF NOT EXISTS oauth_identities_provider_user
    ON oauth_identities(provider, provider_user_id);

CREATE INDEX IF NOT EXISTS oauth_identities_user
    ON oauth_identities(user_id);
