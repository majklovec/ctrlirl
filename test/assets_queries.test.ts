/*
 * How many SQL statements the assets store runs: a listing, the media
 * browser and a subtree delete must not run one or more statements per
 * folder they touch.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AppDatabase, openDatabase } from "../server/core/db";
import {
	type Assets,
	createAssets,
} from "../server/pages/assets/backend/registry";

const PROJECT = "project";

describe("assets store statements", () => {
	let db: AppDatabase;
	let assets: Assets;
	let storageDir: string;
	let statements = 0;

	/** The number of statements `fn` prepares. */
	const counted = (fn: () => unknown): number => {
		statements = 0;
		fn();
		return statements;
	};
	/** `count` folders named `<prefix> <n>` under `parent`, with their ids. */
	const folders = (parent: string, prefix: string, count: number) =>
		Array.from(
			{ length: count },
			(_, n) => assets.createFolder(PROJECT, parent, `${prefix} ${n}`).id,
		);
	const upload = (folder: string, name: string, type = "image/png") =>
		assets.uploadFile(PROJECT, folder, name, type, new Uint8Array(1)).id;

	beforeAll(async () => {
		storageDir = mkdtempSync(join(tmpdir(), "ctrlirl-assets-queries-"));
		db = await openDatabase(":memory:");
		const prepare = db.$client.prepare.bind(db.$client);
		db.$client.prepare = ((...args: Parameters<typeof prepare>) => {
			statements++;
			return prepare(...args);
		}) as typeof prepare;
		assets = createAssets({ db, storageDir });
	});
	afterAll(() => {
		db.$client.close();
		rmSync(storageDir, { recursive: true, force: true });
	});

	test("a folder listing costs the same for two children as for twenty", () => {
		const root = assets.rootFolder(PROJECT).id;
		const few = assets.createFolder(PROJECT, root, "few").id;
		const many = assets.createFolder(PROJECT, root, "many").id;
		const [first] = folders(few, "child", 2);
		const twenty = folders(many, "child", 20);
		folders(first, "grandchild", 1);
		upload(first, "a.png");
		upload(twenty[19], "a.png");
		upload(twenty[19], "b.png");

		const forFew = counted(() => assets.listFolders(PROJECT, few));
		const forMany = counted(() => assets.listFolders(PROJECT, many));
		expect(forMany).toBe(forFew);
		expect(forMany).toBeLessThanOrEqual(3);

		// The counts each row carries are still its own.
		expect(
			assets
				.listFolders(PROJECT, few)
				.map((f) => [f.name, f.hasChildren, f.fileCount]),
		).toEqual([
			["child 0", true, 1],
			["child 1", false, 0],
		]);
		const listed = assets.listFolders(PROJECT, many);
		expect(listed).toHaveLength(20);
		expect(listed.at(-1)).toMatchObject({
			name: "child 9",
			hasChildren: false,
			fileCount: 0,
		});
		expect(listed.find((f) => f.id === twenty[19])).toMatchObject({
			hasChildren: false,
			fileCount: 2,
		});
		expect(
			counted(() => assets.listFolders(PROJECT, first)),
		).toBeLessThanOrEqual(3);
	});

	test("the list of every folder does not run statements per folder", () => {
		const before = assets.allFolders(PROJECT).length;
		const cost = counted(() => assets.allFolders(PROJECT));
		folders(assets.rootFolder(PROJECT).id, "more", 10);
		expect(assets.allFolders(PROJECT)).toHaveLength(before + 10);
		expect(counted(() => assets.allFolders(PROJECT))).toBe(cost);
		expect(cost).toBeLessThanOrEqual(3);
	});

	test("the media browser reads the files once, however many folders hold them", () => {
		const root = assets.rootFolder(PROJECT).id;
		const cost = counted(() => assets.browseFiles(PROJECT, "video"));
		const [a, b] = folders(root, "clips", 2);
		const [deep] = folders(b, "deep", 1);
		upload(a, "one.mp4", "video/mp4");
		upload(deep, "two.mp4", "video/mp4");
		upload(deep, "still.png");

		expect(counted(() => assets.browseFiles(PROJECT, "video"))).toBe(cost);
		expect(cost).toBeLessThanOrEqual(4);
		expect(
			assets.browseFiles(PROJECT, "video").map((f) => `${f.path}/${f.name}`),
		).toEqual(["clips 0/one.mp4", "clips 1/deep 0/two.mp4"]);
	});

	test("a subtree delete does not run statements per folder", () => {
		const root = assets.rootFolder(PROJECT).id;
		const build = (name: string, width: number) => {
			const top = assets.createFolder(PROJECT, root, name).id;
			const files = folders(top, "branch", width).flatMap((branch) => [
				upload(branch, "a.png"),
				upload(folders(branch, "leaf", 1)[0], "b.png"),
			]);
			return { top, files };
		};
		const small = build("small tree", 1);
		const large = build("large tree", 8);
		const kept = upload(root, "kept.png");

		const forSmall = counted(() => assets.deleteFolder(PROJECT, small.top));
		const forLarge = counted(() => assets.deleteFolder(PROJECT, large.top));
		expect(forLarge).toBe(forSmall);

		for (const id of [...small.files, ...large.files]) {
			expect(existsSync(join(storageDir, id))).toBe(false);
			expect(() => assets.fileMeta(PROJECT, id)).toThrow("File not found");
		}
		expect(() => assets.listFolders(PROJECT, large.top)).not.toThrow();
		expect(assets.listFolders(PROJECT, large.top)).toEqual([]);
		expect(
			assets.allFolders(PROJECT).some((f) => f.name.startsWith("branch")),
		).toBe(false);
		expect(existsSync(join(storageDir, kept))).toBe(true);
		expect(assets.fileMeta(PROJECT, kept).name).toBe("kept.png");
	});

	test("a folder with more children than one IN list holds is listed and deleted whole", () => {
		const root = assets.rootFolder(PROJECT).id;
		const wide = assets.createFolder(PROJECT, root, "wide").id;
		const insert = db.$client.prepare(
			"INSERT INTO asset_folders (id, project_id, parent_id, name, created_at) VALUES (?, ?, ?, ?, 1)",
		);
		db.$client.transaction(() => {
			for (let n = 0; n < 1200; n++)
				insert.run(
					`wide-${n}`,
					PROJECT,
					wide,
					`w${String(n).padStart(4, "0")}`,
				);
			insert.run("wide-grandchild", PROJECT, "wide-1199", "grandchild");
		})();
		const first = upload("wide-0", "a.png");
		const last = upload("wide-1199", "b.png");

		const listed = assets.listFolders(PROJECT, wide);
		expect(listed).toHaveLength(1200);
		expect(listed[0]).toMatchObject({
			id: "wide-0",
			hasChildren: false,
			fileCount: 1,
		});
		expect(listed[1199]).toMatchObject({
			id: "wide-1199",
			hasChildren: true,
			fileCount: 1,
		});
		expect(listed[600]).toMatchObject({ hasChildren: false, fileCount: 0 });
		expect(
			counted(() => assets.listFolders(PROJECT, wide)),
		).toBeLessThanOrEqual(3);

		// 1202 folders: three IN lists per statement kind.
		assets.deleteFolder(PROJECT, wide);
		expect(
			db.$client
				.query("SELECT count(*) AS n FROM asset_folders WHERE id LIKE 'wide-%'")
				.get(),
		).toEqual({ n: 0 });
		for (const id of [first, last]) {
			expect(existsSync(join(storageDir, id))).toBe(false);
			expect(() => assets.fileMeta(PROJECT, id)).toThrow("File not found");
		}
	});
});
