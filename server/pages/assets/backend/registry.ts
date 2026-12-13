/*
 * Assets manager backend: a per-project folder tree with file storage.
 *
 * Every project owns an isolated subtree — all queries are project_id-scoped, so a
 * project only ever sees (or mutates) their own folders and files. Each project's
 * tree has a single root folder (created lazily on first access). File bytes
 * live on disk in the server's storage directory (one file per asset, keyed
 * by its id); the database keeps only the metadata.
 *
 * The API is child-oriented (list children of a folder) so the frontend can
 * load the tree lazily as it expands.
 */
import { and, eq, inArray, isNull, like, type SQL, sql } from "drizzle-orm";
import type { AppDatabase } from "../../../core/db";
import { assetFiles, assetFolders } from "../../../core/schema";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ApiError } from "../../../../shared/params";

export const ROOT_NAME = "Root";
const MAX_NAME_LENGTH = 200;
const MAX_FOLDER_DEPTH = 16;
export const MAX_FILE_SIZE = 200 * 1024 * 1024;
/** Ids per `IN (…)` list: well under SQLite's bound-parameter limit. */
const IN_LIST_MAX = 500;

function chunks<T>(items: readonly T[], size = IN_LIST_MAX): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < items.length; i += size)
		out.push(items.slice(i, i + size));
	return out;
}

export interface AssetFolder {
	id: string;
	parentId: string | null;
	name: string;
	createdAt: number;
	/** `true` when the folder has at least one subfolder (tree chevron). */
	hasChildren: boolean;
	/** Number of files directly in the folder. */
	fileCount: number;
}

export interface AssetFile {
	id: string;
	folderId: string;
	name: string;
	size: number;
	mimeType: string;
	createdAt: number;
	updatedAt: number;
}

/** A folder as stored; `AssetFolder` adds the two counts. */
interface FolderRow {
	id: string;
	projectId: string | null;
	parentId: string | null;
	name: string;
	createdAt: number;
}

const FOLDER_COLUMNS = {
	id: assetFolders.id,
	projectId: assetFolders.projectId,
	parentId: assetFolders.parentId,
	name: assetFolders.name,
	createdAt: assetFolders.createdAt,
};
/** Selected under the API's names, so a row is an `AssetFile`. */
const FILE_COLUMNS = {
	id: assetFiles.id,
	folderId: assetFiles.folderId,
	name: assetFiles.name,
	size: assetFiles.size,
	mimeType: assetFiles.mimeType,
	createdAt: assetFiles.createdAt,
	updatedAt: assetFiles.updatedAt,
};

// Every condition names the project, so another project's id matches nothing.
const folderIs = (project: string, id: string) =>
	and(eq(assetFolders.id, id), eq(assetFolders.projectId, project));
const fileIs = (project: string, id: string) =>
	and(eq(assetFiles.id, id), eq(assetFiles.projectId, project));
/** The project's root folder: the one without a parent. */
const rootOf = (project: string) =>
	and(eq(assetFolders.projectId, project), isNull(assetFolders.parentId));
const childrenOf = (project: string, parentId: string) =>
	and(eq(assetFolders.projectId, project), eq(assetFolders.parentId, parentId));
const filesIn = (project: string, folderId: string) =>
	and(eq(assetFiles.projectId, project), eq(assetFiles.folderId, folderId));
const byName = (column: typeof assetFolders.name | typeof assetFiles.name) =>
	sql`${column} COLLATE NOCASE`;

export interface Assets {
	/** The project's single root folder (created on first access). */
	rootFolder(project: string): AssetFolder;
	/** The child folders of `parentId` (`null` for the root list). */
	listFolders(project: string, parentId: string | null): AssetFolder[];
	/** Every folder of the project (move-target pickers). */
	allFolders(project: string): AssetFolder[];
	createFolder(project: string, parentId: string, name: string): AssetFolder;
	renameFolder(project: string, folderId: string, name: string): AssetFolder;
	moveFolder(project: string, folderId: string, parentId: string): AssetFolder;
	deleteFolder(project: string, folderId: string): void;
	listFiles(project: string, folderId: string): AssetFile[];
	uploadFile(
		project: string,
		folderId: string,
		name: string,
		mimeType: string,
		data: Uint8Array,
	): AssetFile;
	renameFile(project: string, fileId: string, name: string): AssetFile;
	moveFile(project: string, fileId: string, folderId: string): AssetFile;
	deleteFile(project: string, fileId: string): void;
	/** A file's metadata (project_id-checked; for the drag-and-drop move path). */
	fileMeta(project: string, fileId: string): AssetFile;
	/** The file metadata + raw bytes (project_id-checked). */
	fileBlob(
		project: string,
		fileId: string,
	): { file: AssetFile; data: Uint8Array };
	/**
	 * The project's files of one media kind, flattened across the whole tree
	 * with their folder path (the overlay editor's asset picker).
	 */
	browseFiles(
		project: string,
		kind: "image" | "video" | "audio",
	): (AssetFile & { path: string })[];
}

export function createAssets({
	db,
	storageDir = "assets",
}: {
	db: AppDatabase | null;
	/** Directory the asset files are written to (flat, one file per id). */
	storageDir: string;
}): Assets {
	if (!db) {
		// `--no-auth` runs without a project database: the asset API stays
		// disabled and answers with empty lists.
		const unavailable = () => {
			throw new ApiError("Assets are unavailable");
		};
		return {
			rootFolder: unavailable,
			listFolders: () => [],
			allFolders: () => [],
			createFolder: unavailable,
			renameFolder: unavailable,
			moveFolder: unavailable,
			deleteFolder: unavailable,
			listFiles: () => [],
			uploadFile: unavailable,
			renameFile: unavailable,
			moveFile: unavailable,
			deleteFile: unavailable,
			fileMeta: unavailable,
			fileBlob: unavailable,
			browseFiles: () => [],
		};
	}
	const database: AppDatabase = db;

	const now = () => Date.now();

	// File bytes live on disk, one file per asset id (ids are server-minted
	// UUIDs, so a flat layout is collision-free and path-safe).
	const storagePath = (fileId: string): string => join(storageDir, fileId);

	const removeDiskFile = (fileId: string): void => {
		try {
			rmSync(storagePath(fileId), { force: true });
		} catch {
			// a missing disk file is not an error
		}
	};

	/** Validate a folder/file display name and return its trimmed form. */
	function parseName(raw: unknown, what: "folder" | "file"): string {
		if (typeof raw !== "string") throw new ApiError(`${what} name is required`);
		const name = raw.trim();
		if (!name) throw new ApiError(`${what} name is required`);
		if (name.length > MAX_NAME_LENGTH)
			throw new ApiError(`${what} name is too long (max ${MAX_NAME_LENGTH})`);
		if (name.includes("/"))
			throw new ApiError(`${what} name cannot contain “/”`);
		if (/[\x00-\x1f]/.test(name))
			throw new ApiError(`${what} name contains invalid characters`);
		return name;
	}

	const count = (
		table: typeof assetFolders | typeof assetFiles,
		where: SQL | undefined,
	): number =>
		database.select({ n: sql<number>`count(*)` }).from(table).where(where).get()
			?.n ?? 0;

	const folderById = (project: string, id: string): FolderRow | undefined =>
		database
			.select(FOLDER_COLUMNS)
			.from(assetFolders)
			.where(folderIs(project, id))
			.get();

	const getFolder = (project: string, id: string): FolderRow => {
		const row = folderById(project, id);
		if (!row) throw new ApiError("Folder not found", 404);
		return row;
	};

	const getFile = (project: string, id: string): AssetFile => {
		const file = database
			.select(FILE_COLUMNS)
			.from(assetFiles)
			.where(fileIs(project, id))
			.get();
		if (!file) throw new ApiError("File not found", 404);
		return file;
	};

	/** Ancestor chain of `folderId` (the folder itself first). */
	const ancestorIds = (project: string, folderId: string): string[] => {
		const chain: string[] = [];
		let current: FolderRow | undefined = getFolder(project, folderId);
		while (current) {
			chain.push(current.id);
			if (!current.parentId) break;
			current = folderById(project, current.parentId);
		}
		return chain;
	};

	/** Whether the folder already holds a file of exactly this name. */
	const nameTaken = (
		project: string,
		folderId: string,
		name: string,
	): boolean =>
		count(
			assetFiles,
			and(filesIn(project, folderId), eq(assetFiles.name, name)),
		) > 0;

	/**
	 * The project's rows of `table` counted per `owner` column value: one
	 * grouped statement. `ids` narrows it to those owners; without it the
	 * whole project is counted.
	 */
	function countsBy(
		table: typeof assetFolders | typeof assetFiles,
		owner: typeof assetFolders.parentId | typeof assetFiles.folderId,
		project: string,
		ids?: string[],
	): Map<string | null, number> {
		const inProject = eq(table.projectId, project);
		const rows = database
			.select({ owner, n: sql<number>`count(*)` })
			.from(table)
			.where(ids ? and(inProject, inArray(owner, ids)) : inProject)
			.groupBy(owner)
			.all();
		return new Map(rows.map((row) => [row.owner, row.n]));
	}

	/** The API shape of folder rows: each gains its subfolder and file counts. */
	function toFolders(project: string, rows: FolderRow[]): AssetFolder[] {
		if (rows.length === 0) return [];
		const ids =
			rows.length <= IN_LIST_MAX ? rows.map((row) => row.id) : undefined;
		const subfolders = countsBy(
			assetFolders,
			assetFolders.parentId,
			project,
			ids,
		);
		const files = countsBy(assetFiles, assetFiles.folderId, project, ids);
		return rows.map((row) => ({
			id: row.id,
			parentId: row.parentId,
			name: row.name,
			createdAt: row.createdAt,
			hasChildren: (subfolders.get(row.id) ?? 0) > 0,
			fileCount: files.get(row.id) ?? 0,
		}));
	}

	const toFolder = (project: string, row: FolderRow): AssetFolder =>
		toFolders(project, [row])[0];

	/** The project's root folder row, created on first access. */
	function ensureRoot(project: string): FolderRow {
		const existing = database
			.select(FOLDER_COLUMNS)
			.from(assetFolders)
			.where(rootOf(project))
			.get();
		if (existing) return existing;
		const root: FolderRow = {
			id: randomUUID(),
			projectId: project,
			parentId: null,
			name: ROOT_NAME,
			createdAt: now(),
		};
		database.insert(assetFolders).values(root).run();
		return root;
	}

	const rootFolder = (project: string): AssetFolder =>
		toFolder(project, ensureRoot(project));

	function listFolders(
		project: string,
		parentId: string | null,
	): AssetFolder[] {
		if (parentId === null) ensureRoot(project);
		const rows = database
			.select(FOLDER_COLUMNS)
			.from(assetFolders)
			.where(
				parentId === null ? rootOf(project) : childrenOf(project, parentId),
			)
			.orderBy(byName(assetFolders.name))
			.all();
		return toFolders(project, rows);
	}

	function allFolders(project: string): AssetFolder[] {
		const rows = database
			.select(FOLDER_COLUMNS)
			.from(assetFolders)
			.where(eq(assetFolders.projectId, project))
			.all();
		return toFolders(project, rows);
	}

	function createFolder(
		project: string,
		parentId: string,
		name: string,
	): AssetFolder {
		const clean = parseName(name, "folder");
		getFolder(project, parentId);
		const taken = count(
			assetFolders,
			and(
				childrenOf(project, parentId),
				sql`${assetFolders.name} = ${clean} COLLATE NOCASE`,
			),
		);
		if (taken)
			throw new ApiError("A folder with this name already exists", 409);
		const depth = ancestorIds(project, parentId).length + 1;
		if (depth > MAX_FOLDER_DEPTH)
			throw new ApiError(`Folder is too deep (max ${MAX_FOLDER_DEPTH})`);
		const id = randomUUID();
		database
			.insert(assetFolders)
			.values({
				id,
				projectId: project,
				parentId,
				name: clean,
				createdAt: now(),
			})
			.run();
		return toFolder(project, getFolder(project, id));
	}

	function renameFolder(
		project: string,
		folderId: string,
		name: string,
	): AssetFolder {
		const clean = parseName(name, "folder");
		const folder = getFolder(project, folderId);
		if (folder.parentId === null)
			throw new ApiError("The root folder cannot be renamed");
		database
			.update(assetFolders)
			.set({ name: clean })
			.where(folderIs(project, folderId))
			.run();
		return toFolder(project, getFolder(project, folderId));
	}

	function moveFolder(
		project: string,
		folderId: string,
		parentId: string,
	): AssetFolder {
		const folder = getFolder(project, folderId);
		if (folder.parentId === null)
			throw new ApiError("The root folder cannot be moved");
		const parent = getFolder(project, parentId);
		if (parent.id === folderId)
			throw new ApiError("A folder cannot be moved into itself");
		const chain = ancestorIds(project, parentId);
		if (chain.includes(folderId))
			throw new ApiError("A folder cannot be moved into its own subtree");
		const depth = chain.length + 1;
		if (depth > MAX_FOLDER_DEPTH)
			throw new ApiError(`Folder is too deep (max ${MAX_FOLDER_DEPTH})`);
		database
			.update(assetFolders)
			.set({ parentId })
			.where(folderIs(project, folderId))
			.run();
		return toFolder(project, getFolder(project, folderId));
	}

	/** `folderId` and every folder below it, in one recursive statement. */
	function subtreeIds(project: string, folderId: string): string[] {
		// UNION (not UNION ALL) drops repeats, so a corrupt parent loop ends.
		// CROSS JOIN pins the join order: each found folder looks its children
		// up in the (project, parent) index. Left to the planner, every step
		// scans all of the project's folders.
		const rows = database.all<{ id: string }>(sql`
			WITH RECURSIVE subtree(id) AS (
				SELECT ${folderId}
				UNION
				SELECT ${assetFolders.id} FROM subtree CROSS JOIN ${assetFolders}
				WHERE ${assetFolders.projectId} = ${project}
					AND ${assetFolders.parentId} = subtree.id
			)
			SELECT id FROM subtree
		`);
		return rows.map((row) => row.id);
	}

	function deleteFolder(project: string, folderId: string): void {
		const folder = getFolder(project, folderId);
		if (folder.parentId === null)
			throw new ApiError("The root folder cannot be deleted");
		const doomed = subtreeIds(project, folderId);
		// The disk file names are the file ids — collect them while the rows
		// still exist.
		const doomedFileIds = chunks(doomed).flatMap((ids) =>
			database
				.select({ id: assetFiles.id })
				.from(assetFiles)
				.where(
					and(
						eq(assetFiles.projectId, project),
						inArray(assetFiles.folderId, ids),
					),
				)
				.all()
				.map((file) => file.id),
		);
		database.transaction((t) => {
			for (const ids of chunks(doomed)) {
				t.delete(assetFiles)
					.where(
						and(
							eq(assetFiles.projectId, project),
							inArray(assetFiles.folderId, ids),
						),
					)
					.run();
				t.delete(assetFolders)
					.where(
						and(
							eq(assetFolders.projectId, project),
							inArray(assetFolders.id, ids),
						),
					)
					.run();
			}
		});
		for (const id of doomedFileIds) removeDiskFile(id);
	}

	function listFiles(project: string, folderId: string): AssetFile[] {
		getFolder(project, folderId); // project_id + existence check
		return database
			.select(FILE_COLUMNS)
			.from(assetFiles)
			.where(filesIn(project, folderId))
			.orderBy(byName(assetFiles.name))
			.all();
	}

	/** The name as given, or `name (n).ext` with the smallest free `n`. */
	function uniqueName(project: string, folderId: string, name: string): string {
		if (!nameTaken(project, folderId, name)) return name;
		const dot = name.lastIndexOf(".");
		const base = dot > 0 ? name.slice(0, dot) : name;
		const ext = dot > 0 ? name.slice(dot) : "";
		for (let i = 1; ; i++) {
			const candidate = `${base} (${i})${ext}`;
			if (candidate.length > MAX_NAME_LENGTH)
				throw new ApiError("File name is too long", 409);
			if (!nameTaken(project, folderId, candidate)) return candidate;
		}
	}

	function uploadFile(
		project: string,
		folderId: string,
		name: string,
		mimeType: string,
		data: Uint8Array,
	): AssetFile {
		const clean = parseName(name, "file");
		getFolder(project, folderId);
		// Browser File objects carry `;charset=utf-8` on text/* types —
		// store the bare media type, not the parameter.
		const mime = (mimeType || "").split(";")[0].trim();
		if (data.byteLength > MAX_FILE_SIZE)
			throw new ApiError(
				`File is too large (max ${Math.round(MAX_FILE_SIZE / 1024 / 1024)} MB)`,
				413,
			);
		const finalName = uniqueName(project, folderId, clean);
		const id = randomUUID();
		const ts = now();
		// Bytes go to the storage directory; the row keeps only the metadata.
		mkdirSync(storageDir, { recursive: true });
		writeFileSync(storagePath(id), data);
		database
			.insert(assetFiles)
			.values({
				id,
				projectId: project,
				folderId,
				name: finalName,
				size: data.byteLength,
				mimeType: mime || "application/octet-stream",
				createdAt: ts,
				updatedAt: ts,
			})
			.run();
		return getFile(project, id);
	}

	function renameFile(
		project: string,
		fileId: string,
		name: string,
	): AssetFile {
		const clean = parseName(name, "file");
		const file = getFile(project, fileId);
		if (clean !== file.name && nameTaken(project, file.folderId, clean))
			throw new ApiError("A file with this name already exists", 409);
		database
			.update(assetFiles)
			.set({ name: clean, updatedAt: now() })
			.where(fileIs(project, fileId))
			.run();
		return getFile(project, fileId);
	}

	function moveFile(
		project: string,
		fileId: string,
		folderId: string,
	): AssetFile {
		const file = getFile(project, fileId);
		getFolder(project, folderId);
		if (file.folderId !== folderId && nameTaken(project, folderId, file.name))
			throw new ApiError("A file with this name already exists", 409);
		database
			.update(assetFiles)
			.set({ folderId, updatedAt: now() })
			.where(fileIs(project, fileId))
			.run();
		return getFile(project, fileId);
	}

	function deleteFile(project: string, fileId: string): void {
		getFile(project, fileId);
		database.delete(assetFiles).where(fileIs(project, fileId)).run();
		removeDiskFile(fileId);
	}

	function fileBlob(
		project: string,
		fileId: string,
	): { file: AssetFile; data: Uint8Array } {
		const file = getFile(project, fileId);
		let data: Uint8Array;
		try {
			data = new Uint8Array(readFileSync(storagePath(fileId)));
		} catch {
			throw new ApiError("File not found", 404);
		}
		return { file, data };
	}

	function browseFiles(
		project: string,
		kind: "image" | "video" | "audio",
	): (AssetFile & { path: string })[] {
		ensureRoot(project);
		const folders = database
			.select(FOLDER_COLUMNS)
			.from(assetFolders)
			.where(eq(assetFolders.projectId, project))
			.all();
		const files = database
			.select(FILE_COLUMNS)
			.from(assetFiles)
			.where(
				and(
					eq(assetFiles.projectId, project),
					like(assetFiles.mimeType, `${kind}/%`),
				),
			)
			.orderBy(byName(assetFiles.name))
			.all();
		// Both grouped in query order, so each folder's files stay sorted.
		const subfoldersOf = Map.groupBy(folders, (folder) => folder.parentId);
		const filesOf = Map.groupBy(files, (file) => file.folderId);
		const out: (AssetFile & { path: string })[] = [];
		// Walk the tree depth-first; `path` is the folder chain without the
		// root folder itself (its name is constant).
		const walk = (folderId: string, trail: string[]): void => {
			for (const file of filesOf.get(folderId) ?? [])
				out.push({ ...file, path: trail.join("/") });
			const children = (subfoldersOf.get(folderId) ?? []).sort((a, b) =>
				a.name.localeCompare(b.name),
			);
			for (const child of children) walk(child.id, [...trail, child.name]);
		};
		for (const root of subfoldersOf.get(null) ?? []) walk(root.id, []);
		out.sort((a, b) => (a.path + a.name).localeCompare(b.path + b.name));
		return out;
	}

	return {
		rootFolder,
		listFolders,
		allFolders,
		createFolder,
		renameFolder,
		moveFolder,
		deleteFolder,
		listFiles,
		uploadFile,
		renameFile,
		moveFile,
		deleteFile,
		fileMeta: getFile,
		fileBlob,
		browseFiles,
	};
}
