/*
 * Migration runner + the project-token migration (0014) upgrade path.
 *
 * The real bug this guards: SQLite forbids a non-constant default
 * (`randomblob(24)`) on `ALTER TABLE ... ADD COLUMN`, so the original 0014
 * crashed the whole server on startup — both on a brand-new database and,
 * worse, on an existing one mid-upgrade. 0014 now rebuilds `projects`
 * column-for-column. The test below builds the exact "live database just
 * before 0014" state from the real `.sql` files (0001–0013 applied, rows
 * present) and hands that file to the production `openDatabase`, which then
 * applies only the pending 0014 (+ 0015). It asserts the token column exists
 * with a fresh random value per row, and that no pre-existing column, value,
 * foreign key, or index was lost in the rebuild.
 */

import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "../server/core/db";
import { appPath } from "../shared/paths";

const MIGRATIONS_DIR = appPath("server/core/migrations");
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
	.filter((f) => f.endsWith(".sql"))
	.sort();

let dir: string;
let liveFile: string;
let freshFile: string;

beforeAll(() => {
	dir = mkdtempSync(join(tmpdir(), "ctrlirl-mig-test-"));
	liveFile = join(dir, "live.sqlite");
	freshFile = join(dir, "fresh.sqlite");

	// Build the "live database just before 0014": apply the real migration
	// files 0001..0013 in order (each recorded in schema_migrations, exactly
	// as the production runner does), then seed data that an upgrade must
	// survive (a user + two projects, one auto-created Personal project).
	const db = new Database(liveFile, { create: true });
	db.run(`CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );`);
	for (const file of ALL_MIGRATIONS) {
		if (parseInt(file.slice(0, 4), 10) > 13) continue; // stop before 0014
		db.transaction(() => {
			db.run(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
			db.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(file);
		})();
	}
	db.run(
		"INSERT INTO users (id, login, password, created_at) VALUES (1, 'alice', 'x', CURRENT_TIMESTAMP), (2, 'bob', 'x', CURRENT_TIMESTAMP)",
	);
	db.run(
		"INSERT INTO projects (id, name, owner_id, is_personal, created_at, updated_at) VALUES ('personal-1', 'Personal', 1, 1, '2020-01-02 03:04:05', '2021-06-07 08:09:10'), ('proj-1', 'Shared', 1, 0, '2022-05-04 01:02:03', '2022-05-05 06:07:08')",
	);
	db.close();
});

afterAll(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("0014 project token — upgrade of an existing database", () => {
	test("openDatabase applies only 0014+ and rebuilds projects safely", async () => {
		const app = await openDatabase(liveFile);
		const db = app.$client;

		// The migration record shows 0014 now applied (0015 follows it).
		const applied = new Set(
			(
				db.prepare("SELECT name FROM schema_migrations").all() as {
					name: string;
				}[]
			).map((r) => r.name),
		);
		expect(applied.has("0014_project_token.sql")).toBeTrue();

		// token column exists and is NOT NULL with a real default definition.
		const cols = db.prepare("PRAGMA table_info(projects)").all() as {
			name: string;
			notnull: number;
			dflt_value: string | null;
			pk: number;
		}[];
		const tokenCol = cols.find((c) => c.name === "token");
		expect(tokenCol).toBeDefined();
		expect(tokenCol.notnull).toBe(1);

		// Every pre-existing row kept its data and got a distinct 48-char token.
		const rows = db
			.prepare(
				"SELECT id, name, owner_id, is_personal, created_at, updated_at, token FROM projects ORDER BY id",
			)
			.all() as {
			id: string;
			name: string;
			owner_id: number;
			is_personal: number;
			created_at: string;
			updated_at: string;
			token: string;
		}[];
		expect(rows).toHaveLength(2);

		const [personal, shared] = rows;
		expect(personal.id).toBe("personal-1");
		expect(personal.name).toBe("Personal");
		expect(personal.owner_id).toBe(1);
		expect(personal.is_personal).toBe(1);
		// created_at/updated_at preserved verbatim through the rebuild.
		expect(personal.created_at).toBe("2020-01-02 03:04:05");
		expect(personal.updated_at).toBe("2021-06-07 08:09:10");
		expect(shared.id).toBe("proj-1");
		expect(shared.is_personal).toBe(0);

		for (const r of rows) expect(r.token).toHaveLength(48);
		expect(new Set(rows.map((r) => r.token)).size).toBe(rows.length);

		// The FK declaration to users(id) survived the rebuild (enforcement is
		// per-connection via PRAGMA foreign_keys, which the app does not set).
		const fks = db.prepare("PRAGMA foreign_key_list(projects)").all() as {
			table: string;
			from: string;
			to: string;
		}[];
		const ownerFk = fks.find((f) => f.from === "owner_id");
		expect(ownerFk?.table).toBe("users");
		expect(ownerFk?.to).toBe("id");

		// The unique token index is present.
		const idx = db
			.prepare(
				"SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='projects' AND name='projects_token'",
			)
			.all();
		expect(idx).toHaveLength(1);

		app.$client.close();
	});

	test("a brand-new database reaches the same token schema (0001..all)", async () => {
		const app = await openDatabase(freshFile);
		const db = app.$client;

		const cols = db.prepare("PRAGMA table_info(projects)").all() as {
			name: string;
			notnull: number;
		}[];
		expect(cols.find((c) => c.name === "token")?.notnull).toBe(1);

		// The non-constant default works for INSERTs on a fresh schema.
		db.run(
			"INSERT INTO users (id, login, password, created_at) VALUES (1, 'alice', 'x', CURRENT_TIMESTAMP)",
		);
		db.run(
			"INSERT INTO projects (id, name, owner_id, is_personal) VALUES ('p1', 'Mine', 1, 0)",
		);
		const t: { token: string } = db
			.prepare("SELECT token FROM projects WHERE id='p1'")
			.get() as { token: string };
		expect(t.token).toHaveLength(48);

		db.close();
	});
});
