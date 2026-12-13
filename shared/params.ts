/*
 * Request parameter validation for the WebSocket API. Every helper throws an
 * ApiError (HTTP-like `code`, 400 by default) with a message naming the parameter.
 */
import {
	COLOR_RE,
	HOSTNAME_RE,
	PASSWORD_MAX,
	PASSWORD_MIN,
	REMOTE_URL_RE,
	USERNAME_RE,
} from "./validate";

export type Params = Record<string, unknown>;

export class ApiError extends Error {
	constructor(
		message: string,
		readonly code = 400,
	) {
		super(message);
	}
}

export function requireString(p: Params, key: string): string {
	const v = p[key];
	if (typeof v === "number") return String(v);
	if (typeof v === "string" && v) return v;
	throw new ApiError(`${key} is required`);
}

export function optionalStringList(
	p: Params,
	key: string,
): string[] | undefined {
	const v = p[key];
	if (v === undefined) return undefined;
	if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
		throw new ApiError(`${key} must be an array of strings`);
	}
	return v;
}

export function optionalInt(
	p: Params,
	key: string,
	fallback: number,
	min: number,
	max: number,
): number {
	const v = p[key];
	if (v === undefined || v === null || v === "") return fallback;
	const n = Number(v);
	if (!Number.isInteger(n) || n < min || n > max) {
		throw new ApiError(`${key} must be an integer between ${min} and ${max}`);
	}
	return n;
}

export function requirePort(p: Params, key: string): string {
	if (p[key] === undefined || p[key] === "")
		throw new ApiError(`${key} is required`);
	return String(optionalInt(p, key, 0, 1, 65535));
}

/** Hostnames / IPs only — anything else could be mistaken for a CLI flag by the child process. */
export function requireHost(p: Params, key: string): string {
	const v = requireString(p, key);
	if (!/^[A-Za-z0-9[][A-Za-z0-9.:_[\]-]*$/.test(v))
		throw new ApiError(`${key} is not a valid host`);
	return v;
}

export function requireBoolean(p: Params, key: string): boolean {
	if (typeof p[key] !== "boolean")
		throw new ApiError(`${key} must be a boolean`);
	return p[key];
}

/** `value` if it is one of `allowed`, else an error naming `key`. */
export function oneOf<T extends string>(
	value: unknown,
	key: string,
	allowed: readonly T[],
): T {
	if (!(allowed as readonly unknown[]).includes(value)) {
		throw new ApiError(`${key} must be one of ${allowed.join(", ")}`);
	}
	return value as T;
}

/** A trimmed string setting: `current` when absent, undefined when blank. */
export function optionalSettingString(
	p: Params,
	key: string,
	current: string | undefined,
): string | undefined {
	const value = p[key];
	if (value === undefined) return current;
	if (typeof value !== "string") throw new ApiError(`${key} must be a string`);
	return value.trim() || undefined;
}

/** A non-negative integer parameter (indexes, counts). */
export function requireIndex(p: Params, key = "index"): number {
	const n = Number(p[key]);
	if (p[key] === undefined || !Number.isInteger(n) || n < 0) {
		throw new ApiError(`${key} must be a non-negative integer`);
	}
	return n;
}

/** A 3GPP PLMN ("505,01" or "50501") normalized to contiguous digits. */
export function optionalPlmn(p: Params, key = "plmn"): string | undefined {
	const v = p[key];
	if (v === undefined || v === null || v === "") return undefined;
	const digits = String(v).replace(/[,\s-]/g, "");
	if (!/^\d{5,6}$/.test(digits))
		throw new ApiError(`${key} must be an MCC,MNC code (e.g. 505,01)`);
	return digits;
}

/** An APN: printable without whitespace (a space means a copy/paste bug). */
export function optionalApn(p: Params, key = "apn"): string | undefined {
	const v = p[key];
	if (v === undefined || v === null || v === "") return undefined;
	if (typeof v !== "string") throw new ApiError(`${key} must be a string`);
	const s = v.trim();
	if (!s) return undefined;
	if (!/^[A-Za-z0-9._:-]{1,64}$/.test(s))
		throw new ApiError(
			`${key} must be 1-64 letters, digits, dots, colons, underscores or dashes`,
		);
	return s;
}

/** An APN username: trimmed, validated, `undefined` when absent/blank. */
export function optionalUsername(
	p: Params,
	key = "username",
): string | undefined {
	const v = p[key];
	if (v === undefined || v === null) return undefined;
	if (typeof v !== "string") throw new ApiError(`${key} must be a string`);
	const s = v.trim();
	if (!s) return undefined;
	if (!USERNAME_RE.test(s))
		throw new ApiError(
			`${key} must be 1-64 letters, digits or . _ @ - characters`,
		);
	return s;
}

/**
 * An APN password: `undefined` when the key is absent (leave as-is), or the
 * raw string otherwise — an empty string explicitly clears the password.
 */
export function optionalPassword(
	p: Params,
	key = "password",
): string | undefined {
	const v = p[key];
	if (v === undefined || v === null) return undefined;
	if (typeof v !== "string") throw new ApiError(`${key} must be a string`);
	return v;
}

/** A boolean that may be omitted (`undefined` = leave as-is). */
export function optionalBoolean(p: Params, key: string): boolean | undefined {
	const v = p[key];
	if (v === undefined) return undefined;
	if (typeof v !== "boolean") throw new ApiError(`${key} must be a boolean`);
	return v;
}

/** ModemManager RATs — the bands `--set-allowed-modes`/`preferred` accept. */
export const RAT_MODES = ["gsm", "umts", "lte", "nr5g"] as const;
export type RatMode = (typeof RAT_MODES)[number];

/** A list of RATs for `--set-allowed-modes`; `undefined` when absent. */
export function optionalRatList(
	p: Params,
	key = "allowedModes",
): string[] | undefined {
	const v = p[key];
	if (v === undefined) return undefined;
	if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) {
		throw new ApiError(`${key} must be an array of strings`);
	}
	for (const rat of v) {
		if (!(RAT_MODES as readonly string[]).includes(rat))
			throw new ApiError(
				`${key} entries must be one of ${RAT_MODES.join(", ")}`,
			);
	}
	return v;
}

/** A single RAT (or none) for `--set-preferred-mode`; `undefined` when absent. */
export function optionalRat(
	p: Params,
	key = "preferredMode",
): string | undefined {
	const v = p[key];
	if (v === undefined || v === null || v === "" || v === "auto")
		return undefined;
	if (typeof v !== "string") throw new ApiError(`${key} must be a string`);
	if (!(RAT_MODES as readonly string[]).includes(v))
		throw new ApiError(`${key} must be one of ${RAT_MODES.join(", ")}`);
	return v;
}

// ----------------------------------------------------------------------
// Device settings (setup wizard and settings page); undefined = not set
// ----------------------------------------------------------------------
function format(
	value: string | undefined,
	re: RegExp,
	message: string,
): string | undefined {
	if (value !== undefined && !re.test(value)) throw new ApiError(message);
	return value;
}

export const checkHostname = (v: string | undefined) =>
	format(
		v,
		HOSTNAME_RE,
		"hostname must contain only letters, numbers, dots and hyphens",
	);
export const checkColor = (v: string | undefined) =>
	format(v, COLOR_RE, "color must be a six-digit hexadecimal color");
export const checkRemoteUrl = (v: string | undefined) =>
	format(v, REMOTE_URL_RE, "remoteUrl must be a ws:// or wss:// URL");
export const checkUsername = (v: string | undefined) =>
	format(
		v,
		USERNAME_RE,
		"username must be 1-64 letters, digits or . _ @ - characters",
	);
/** Device web-login password: enforced length range. */
export const checkPassword = (v: string | undefined) => {
	if (v !== undefined && (v.length < PASSWORD_MIN || v.length > PASSWORD_MAX))
		throw new ApiError(
			`password must be ${PASSWORD_MIN}-${PASSWORD_MAX} characters`,
		);
	return v;
};
