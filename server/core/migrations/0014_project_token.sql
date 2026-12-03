-- Give every project a persistent token of its own: the overlay runtime URLs
-- (and device connections) authenticate with it, so they no longer depend on
-- a device token existing. `randomblob(24)` is a non-constant default, which
-- SQLite allows in CREATE TABLE but forbids in ALTER TABLE ADD COLUMN — so
-- `projects` is rebuilt (column-for-column, in place) with the `token` column
-- and every existing row filled with a fresh random value. The unique index
-- is what the token lookup needs (a UNIQUE constraint cannot ride on a
-- column definition here either).

CREATE TABLE projects_new (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    is_personal INTEGER NOT NULL DEFAULT 0,
    token TEXT NOT NULL DEFAULT (lower(hex(randomblob(24))))
);

INSERT INTO projects_new (id, name, owner_id, created_at, updated_at, is_personal, token)
    SELECT id, name, owner_id, created_at, updated_at, is_personal,
           lower(hex(randomblob(24)))
    FROM projects;

DROP TABLE projects;
ALTER TABLE projects_new RENAME TO projects;

CREATE UNIQUE INDEX IF NOT EXISTS projects_token
    ON projects(token);
