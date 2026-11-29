import { isPlainObject } from "../../../shared/util";
import type { SwitcherConfig } from "./types";

export const SWITCHER_DEFAULTS: SwitcherConfig = {
	obsSourceName: "",
	failBehaviour: "pause",
	autoSwitch: true,
	onlySwitchWhenStreaming: false,
	instantlySwitchOnRecover: true,
	retryAttempts: 5,
	pollIntervalMs: 1000,
	triggers: { low: 500, offline: 400, rtt: 1500 },
	scenes: { normal: "", low: "", offline: "" },
	optionalScenes: { starting: "", ending: "", privacy: "" },
	logToFile: true,
};

function isIntBetween(
	value: unknown,
	min: number,
	max: number,
): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= min &&
		value <= max
	);
}

function applySceneNames<K extends string>(
	target: Record<K, string>,
	raw: unknown,
	keys: readonly K[],
): void {
	if (!isPlainObject(raw)) return;
	for (const key of keys) {
		const name = raw[key];
		if (typeof name === "string") target[key] = name;
	}
}

/** Missing or invalid fields leave the operator's previous settings intact. */
export function mergeSwitcherSettings(
	base: SwitcherConfig,
	raw: Record<string, unknown>,
): SwitcherConfig {
	const out = structuredClone(base);
	if (typeof raw.obsSourceName === "string")
		out.obsSourceName = raw.obsSourceName;
	if (raw.failBehaviour === "pause" || raw.failBehaviour === "ignore") {
		out.failBehaviour = raw.failBehaviour;
	}
	for (const key of [
		"autoSwitch",
		"onlySwitchWhenStreaming",
		"instantlySwitchOnRecover",
		"logToFile",
	] as const) {
		const value = raw[key];
		if (typeof value === "boolean") out[key] = value;
	}
	if (isIntBetween(raw.retryAttempts, 1, 100))
		out.retryAttempts = raw.retryAttempts;
	if (isIntBetween(raw.pollIntervalMs, 200, 3_600_000)) {
		out.pollIntervalMs = raw.pollIntervalMs;
	}
	if (isPlainObject(raw.triggers)) {
		for (const key of ["low", "offline", "rtt"] as const) {
			const threshold = raw.triggers[key];
			if (
				typeof threshold === "number" &&
				Number.isFinite(threshold) &&
				threshold >= 0
			) {
				out.triggers[key] = threshold;
			}
		}
	}
	applySceneNames(out.scenes, raw.scenes, ["normal", "low", "offline"]);
	applySceneNames(out.optionalScenes, raw.optionalScenes, [
		"starting",
		"ending",
		"privacy",
	]);
	return out;
}
