/* Browser-side timezone suggestion for the setup wizard. The IP-geolocation
 * lookup itself runs on the device backend (`setup.geolocate` RPC — every
 * public provider is reachable from there, while most are CORS-blocked in a
 * browser); this module only contributes the purely local signals and ties
 * the chain together: the browser's own zone first, then the device's
 * geolocation answer, then the region of a locale tag. The result prefills a
 * select the operator confirms — never applied silently. */

import {
	countryToTimezone,
	type GeoResult,
	isPlaceholderZone,
	isValidTimeZone,
	regionFromTag,
} from "../geolocate";

export type { GeoResult };
export { countryToTimezone, isPlaceholderZone, isValidTimeZone, regionFromTag };

/** The browser's own timezone setting — the strongest local signal. */
export function browserTimezone(): string | null {
	try {
		const tz = new Intl.DateTimeFormat().resolvedOptions().timeZone;
		return isValidTimeZone(tz) ? tz : null;
	} catch {
		return null;
	}
}

/**
 * Suggest the setup wizard's timezone, strongest signal first: the browser's
 * own zone, then the device's IP-geolocation result (its zone or country),
 * then the region of a locale tag ("cs-CZ" → Europe/Prague). `null` when
 * nothing matches — the caller leaves the field empty for the operator.
 */
export function suggestTimezone(
	geo: GeoResult | null,
	languageTag?: string,
): string | null {
	const local = browserTimezone();
	if (local) return local;
	if (geo?.timezone) return geo.timezone;
	const cc =
		geo?.countryCode ?? (languageTag ? regionFromTag(languageTag) : null);
	return countryToTimezone(cc);
}
