import { describe, expect, test } from "bun:test";
import {
	countryToTimezone,
	isPlaceholderZone,
	normalizeGeoResult,
	regionFromTag,
} from "../shared/geolocate";
import { suggestTimezone } from "../shared/ui/geolocate";

describe("geolocate helpers", () => {
	test("countryToTimezone maps supported-language countries to a primary zone", () => {
		expect(countryToTimezone("CZ")).toBe("Europe/Prague");
		expect(countryToTimezone("JP")).toBe("Asia/Tokyo");
	});

	test("countryToTimezone rejects malformed or unknown country codes", () => {
		expect(countryToTimezone("cz")).toBeNull();
		expect(countryToTimezone("CZH")).toBeNull();
		expect(countryToTimezone(null)).toBeNull();
		expect(countryToTimezone(undefined)).toBeNull();
	});

	test("regionFromTag extracts the region of a BCP-47 tag", () => {
		expect(regionFromTag("cs-CZ")).toBe("CZ");
		expect(regionFromTag("en_GB")).toBe("GB");
		expect(regionFromTag("de")).toBeNull();
		expect(regionFromTag("en-123")).toBeNull();
	});

	test("normalizeGeoResult keeps a valid zone and country as-is", () => {
		expect(
			normalizeGeoResult({ timezone: "Europe/Prague", countryCode: "CZ" }),
		).toEqual({ timezone: "Europe/Prague", countryCode: "CZ" });
	});

	test("normalizeGeoResult derives the zone from the country when the zone is missing or bogus", () => {
		expect(normalizeGeoResult({ countryCode: "JP" })).toEqual({
			timezone: "Asia/Tokyo",
			countryCode: "JP",
		});
		expect(
			normalizeGeoResult({ timezone: "Mars/Olympus", countryCode: "CZ" }),
		).toEqual({ timezone: "Europe/Prague", countryCode: "CZ" });
	});

	test("normalizeGeoResult drops answers with neither a usable zone nor country", () => {
		expect(normalizeGeoResult({})).toBeNull();
		expect(normalizeGeoResult({ timezone: "Nowhere/None" })).toBeNull();
		expect(normalizeGeoResult({ countryCode: "xx" })).toBeNull();
	});

	test("isPlaceholderZone flags the UTC defaults fresh images report", () => {
		expect(isPlaceholderZone("UTC")).toBe(true);
		expect(isPlaceholderZone("Etc/UTC")).toBe(true);
		expect(isPlaceholderZone("Etc/GMT")).toBe(true);
		expect(isPlaceholderZone("Europe/Prague")).toBe(false);
		expect(isPlaceholderZone("")).toBe(false);
		expect(isPlaceholderZone(null)).toBe(false);
	});

	test("suggestTimezone prefers the browser's own zone without any network call", () => {
		const suggested = suggestTimezone(
			{ timezone: "Europe/Prague", countryCode: "CZ" },
			"cs-CZ",
		);
		const local = new Intl.DateTimeFormat().resolvedOptions().timeZone;
		expect(suggested).toBe(local);
	});
});
