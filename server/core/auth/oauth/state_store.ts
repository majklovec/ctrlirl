import { randomBytes } from "node:crypto";
import type { OAuthPending } from "./types";

/*
 * Pending OAuth sign-ins: `state` + `nonce` + PKCE `code_verifier`, kept
 * server-side (never in a cookie) with a 10-minute TTL and single-use
 * consumption — a replayed or expired `state` is never honored.
 */

const PENDING_TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_PENDING = 1000; // backstop so a probe flood cannot grow the map

export class OAuthStateStore {
	private pending = new Map<string, { entry: OAuthPending; at: number }>();

	/** A fresh entry for `provider`; the caller builds the authorize URL. */
	start(provider: string): OAuthPending {
		this.sweep();
		if (this.pending.size >= MAX_PENDING)
			throw new Error("too many pending OAuth sign-ins");
		const entry: OAuthPending = {
			state: randomBytes(32).toString("base64url"),
			provider,
			nonce: randomBytes(32).toString("base64url"),
			codeVerifier: randomBytes(32).toString("base64url"),
			expiresAt: Date.now() + PENDING_TTL_MS,
		};
		this.pending.set(entry.state, { entry, at: Date.now() });
		return entry;
	}

	/** Consume a state exactly once; `null` when unknown, expired or spent,
	 * or when it was started for a different provider. */
	take(
		state: string | null | undefined,
		provider: string,
	): OAuthPending | null {
		if (!state) return null;
		const hit = this.pending.get(state);
		if (!hit) return null;
		this.pending.delete(state); // single-use, even when the checks fail
		if (hit.entry.expiresAt <= Date.now()) return null;
		if (hit.entry.provider !== provider) return null;
		return hit.entry;
	}

	get size(): number {
		return this.pending.size;
	}

	/** Drop expired entries (also caps the map on each `start`). */
	private sweep(): void {
		const now = Date.now();
		for (const [state, hit] of this.pending)
			if (hit.entry.expiresAt <= now) this.pending.delete(state);
	}
}
