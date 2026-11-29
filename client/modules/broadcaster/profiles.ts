import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { isPlainObject } from "../../../shared/util";
import audioOnlyProfile from "./defaults/profiles/audio-only.json";
import copyProfile from "./defaults/profiles/copy.json";
import reencodeH264Profile from "./defaults/profiles/reencode-h264.json";
import reencodeH265Profile from "./defaults/profiles/reencode-h265.json";

export interface Profile {
	id: string;
	name: string;
	desc: string;
	args: string[];
}

const PROFILE_ID_RE = /^[\w.-]{1,64}$/;
export const COPY_ARGS = ["-c", "copy"];
const DEFAULT_PROFILES = {
	"audio-only.json": audioOnlyProfile,
	"copy.json": copyProfile,
	"reencode-h264.json": reencodeH264Profile,
	"reencode-h265.json": reencodeH265Profile,
};

export function readProfiles(
	path: string,
	warn: (message: string) => void,
): Profile[] {
	const directory = resolve(path);
	let files: string[];
	try {
		files = readdirSync(directory);
	} catch {
		return [];
	}

	const profiles: Profile[] = [];
	for (const filename of files) {
		const id = filename.slice(0, -5);
		if (
			filename.startsWith(".") ||
			!filename.endsWith(".json") ||
			!PROFILE_ID_RE.test(id)
		)
			continue;
		try {
			const raw: unknown = JSON.parse(
				readFileSync(join(directory, filename), "utf8"),
			);
			if (!isPlainObject(raw)) {
				warn(`profile file ${filename} must be an object — skipped`);
				continue;
			}
			const args = Array.isArray(raw.args)
				? (raw.args as unknown[]).filter(
						(item): item is string => typeof item === "string",
					)
				: [];
			profiles.push({
				id,
				name: typeof raw.name === "string" ? raw.name : id,
				desc: typeof raw.desc === "string" ? raw.desc : "",
				args: args.length > 0 ? args : COPY_ARGS,
			});
		} catch {
			warn(`profile file ${filename} is invalid JSON — skipped`);
		}
	}
	return profiles.sort((a, b) => a.id.localeCompare(b.id));
}

export function seedProfiles(path: string): void {
	const directory = resolve(path);
	mkdirSync(directory, { recursive: true });
	for (const [filename, profile] of Object.entries(DEFAULT_PROFILES)) {
		const target = join(directory, filename);
		if (!existsSync(target))
			writeFileSync(target, `${JSON.stringify(profile, null, 2)}\n`);
	}
}
