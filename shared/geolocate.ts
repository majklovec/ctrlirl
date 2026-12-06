/* Pure IP-geolocation helpers shared by the device backend (the `setup.geolocate`
 * RPC, which queries the providers) and the browser UI (validating a returned
 * zone, mapping a country code). Free of imports and runtime globals beyond
 * `Intl`, so both sides can use it. */

/** One geolocation answer: the IANA zone (already validated by the caller's
 * provider chain) plus the ISO-3166 alpha-2 country code when known. */
export interface GeoResult {
	timezone: string | null;
	countryCode: string | null;
}

/** A zone is valid when the runtime knows it (constructing a formatter for an
 * unknown name throws). */
export function isValidTimeZone(tz: unknown): tz is string {
	if (typeof tz !== "string" || !tz) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

/** The ISO-3166 alpha-2 shape. */
export const isCountryCode = (cc: unknown): cc is string =>
	typeof cc === "string" && /^[A-Z]{2}$/.test(cc);

/**
 * Static country → primary-zone fallback, used when `Intl.Locale`'s
 * getTimeZones() (a stage-3 proposal, Chrome-only today) is unavailable.
 * Covers the languages the UI supports plus a few common ones.
 */
const COUNTRY_TIMEZONES: Readonly<Record<string, string>> = {
	CZ: "Europe/Prague",
	SK: "Europe/Bratislava",
	PL: "Europe/Warsaw",
	DE: "Europe/Berlin",
	ES: "Europe/Madrid",
	FR: "Europe/Paris",
	IT: "Europe/Rome",
	PT: "Europe/Lisbon",
	RU: "Europe/Moscow",
	CN: "Asia/Shanghai",
	JP: "Asia/Tokyo",
	GB: "Europe/London",
	US: "America/New_York",
};

/** Map an ISO-3166 alpha-2 country code to its primary IANA zone. */
export function countryToTimezone(cc: unknown): string | null {
	if (!isCountryCode(cc)) return null;
	// Preferred: the runtime's own country→zones table (V8 ≥ 99).
	try {
		const loc = new Intl.Locale(`und-${cc}`) as unknown as {
			getTimeZones?: () => string[];
		};
		if (typeof loc.getTimeZones === "function") {
			const zones = loc.getTimeZones();
			if (zones?.length && isValidTimeZone(zones[0])) return zones[0];
		}
	} catch {
		/* no getTimeZones — fall through to the static map */
	}
	const zone = COUNTRY_TIMEZONES[cc];
	return zone && isValidTimeZone(zone) ? zone : null;
}

/** Best-effort country code from a BCP-47 tag ("cs-CZ" → "CZ"). */
export function regionFromTag(tag: string): string | null {
	const region = tag.split(/[-_]/)[1];
	return region && /^[A-Za-z]{2}$/.test(region) ? region.toUpperCase() : null;
}

/** Zones that carry no location information. Fresh images default to UTC, so
 * a host reporting one is treated as unconfigured: the setup wizard then runs
 * its suggestion chain (browser zone → IP geolocation) instead of keeping it. */
const PLACEHOLDER_ZONES: ReadonlySet<string> = new Set([
	"UTC",
	"Etc/UTC",
	"Etc/GMT",
]);

export const isPlaceholderZone = (tz: unknown): boolean =>
	typeof tz === "string" && PLACEHOLDER_ZONES.has(tz);

/** Normalize a raw provider answer: validate the zone (deriving it from the
 * country when the provider only gave one or an invalid zone) and the country
 * code. `null` when neither survived. */
export function normalizeGeoResult(raw: {
	timezone?: unknown;
	countryCode?: unknown;
}): GeoResult | null {
	const countryCode = isCountryCode(raw.countryCode) ? raw.countryCode : null;
	const timezone = isValidTimeZone(raw.timezone)
		? raw.timezone
		: countryToTimezone(countryCode);
	return timezone || countryCode ? { timezone, countryCode } : null;
}
