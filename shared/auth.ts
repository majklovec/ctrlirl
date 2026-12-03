import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

/** The browser session cookie (account login and OAuth sign-in share it). */
export const SESSION_COOKIE = "srtla_session";

/** Create a salted scrypt password hash. */
export function hashPassword(password: string): string {
	const salt = randomBytes(16).toString("hex");
	return `scrypt$${salt}$${scryptSync(password, salt, 64).toString("hex")}`;
}

/** Verify a scrypt password hash in constant time. */
export function verifyPassword(password: string, stored: string): boolean {
	const parts = stored.split("$");
	if (parts.length !== 3 || parts[0] !== "scrypt") return false;
	const expected = Buffer.from(parts[2], "hex");
	if (expected.length === 0) return false;
	return timingSafeEqual(
		scryptSync(password, parts[1], expected.length),
		expected,
	);
}

export function cookieValue(req: Request, name: string): string | null {
	const raw = req.headers.get("cookie");
	if (!raw) return null;
	for (const part of raw.split(";")) {
		const idx = part.indexOf("=");
		if (idx > 0 && part.slice(0, idx).trim() === name)
			return part.slice(idx + 1).trim() || null;
	}
	return null;
}
