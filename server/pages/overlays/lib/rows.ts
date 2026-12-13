/* Row readers for the list-carrying elements (socials, tasks, counters,
 * credits, lower thirds): their `entries`/`counters` props hold arbitrary
 * JSON, so every reader narrows unknown records first. The predicate is the
 * one the inline checks used (`typeof === "object" && !== null`, arrays
 * included) — the helpers must not change coercion. */

/** Narrow an unknown value to a record, or null when it is not one. */
export function asRecord(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null
		? (value as Record<string, unknown>)
		: null;
}

/** The row reader the list elements use: the record when it is one, an
 * empty object otherwise (a non-record row reads as "no fields"). */
export function asRow(value: unknown): Record<string, unknown> {
	return asRecord(value) ?? {};
}
