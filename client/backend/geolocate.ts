/* Server-side IP geolocation for the setup wizard (`setup.geolocate`). Runs
 * on the device, so unlike browser fetches there are no CORS or mixed-content
 * limits: every public provider is usable, including the plain-HTTP ip-api.com
 * endpoint. The device's own public IP is queried — the right signal for a
 * headless device the operator reaches from elsewhere. The result is only a
 * *suggestion*: it prefills the wizard's timezone select, which the operator
 * confirms (VPNs, corp egress and cloud hosts routinely land wrong). */

import {
	type GeoResult,
	normalizeGeoResult,
} from "../../shared/geolocate";

interface ProviderSpec {
	url: string;
	timeoutMs?: number;
	/** Dot path into the JSON body holding the IANA zone. */
	timezonePath?: string;
	/** Dot path into the JSON body holding the ISO-3166 country code. */
	countryPath?: string;
	/** For non-JSON bodies: extracts the country code (Cloudflare trace). */
	countryRegex?: RegExp;
}

const DEFAULT_TIMEOUT_MS = 5000;

/** Tried in order; the first provider that answers with a usable zone or
 * country wins. Failures (offline, rate limit, blocked) move to the next. */
const PROVIDERS: Record<string, ProviderSpec> = {
	"ipwhois.app": {
		url: "https://ipwhois.app/json/",
		timezonePath: "timezone",
		countryPath: "country_code",
	},
	"ipinfo.io": {
		url: "https://ipinfo.io/json",
		timezonePath: "timezone",
		countryPath: "country",
	},
	"ipwho.is": {
		url: "https://ipwho.is/",
		timezonePath: "timezone.id",
		countryPath: "country_code",
	},
	"geojs.io": {
		url: "https://get.geojs.io/v1/ip/geo.json",
		timezonePath: "timezone",
		countryPath: "country_code",
	},
	"ipapi.co": {
		url: "https://ipapi.co/json/",
		timezonePath: "timezone",
		countryPath: "country_code",
	},
	// No HTTPS on the free tier — fine here, this runs on the device.
	"ip-api.com": {
		url: "http://ip-api.com/json/",
		timezonePath: "timezone",
		countryPath: "countryCode",
	},
	// The trace endpoint gives the country only (`loc=XX`); the zone is
	// derived from it via the country→timezone map.
	"cloudflare-trace": {
		url: "https://1.1.1.1/cdn-cgi/trace",
		timeoutMs: 4000,
		countryRegex: /^loc=([A-Z]{2})$/m,
	},
};

/** Read a dot path ("timezone.id") out of a parsed JSON body. */
function pick(body: unknown, path: string): unknown {
	let value = body;
	for (const key of path.split(".")) {
		if (value === null || typeof value !== "object") return undefined;
		value = (value as Record<string, unknown>)[key];
	}
	return value;
}

/** Fetch one provider's body; any failure (network, status, timeout) rejects. */
async function fetchText(url: string, timeoutMs: number): Promise<string> {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), timeoutMs);
	try {
		const res = await fetch(url, { signal: ctrl.signal });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return await res.text();
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Look the device's public IP up through every provider in order and return
 * the first usable result, or `null` when all of them fail — callers keep
 * their defaults (the wizard then leaves the field for the operator).
 */
export async function geolocate(): Promise<GeoResult | null> {
	for (const [name, spec] of Object.entries(PROVIDERS)) {
		try {
			const body = await fetchText(
				spec.url,
				spec.timeoutMs ?? DEFAULT_TIMEOUT_MS,
			);
			const raw = spec.countryRegex
				? { countryCode: spec.countryRegex.exec(body)?.[1] }
				: (() => {
						const json = JSON.parse(body) as unknown;
						return {
							timezone: pick(json, spec.timezonePath ?? ""),
							countryCode: pick(json, spec.countryPath ?? ""),
						};
					})();
			const result = normalizeGeoResult(raw);
			if (result) return result;
		} catch (error: unknown) {
			console.warn(`geolocate: ${name} failed`, error);
		}
	}
	return null;
}