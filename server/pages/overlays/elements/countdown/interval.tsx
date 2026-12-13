/** @jsx m */
/*
 * Countdown's duration formatting — the module's `Interval` timer component
 * and `hashUnit` were dead exports and are gone.
 */

/** Format a milliseconds duration as `H:MM:SS` (hours only when non-zero). */
export function formatDuration(ms: number): string {
	const total = Math.max(0, Math.floor(ms / 1000));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const mm = String(m).padStart(2, "0");
	const ss = String(s).padStart(2, "0");
	return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
