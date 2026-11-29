import { expect, test } from "bun:test";
import {
	mergeSwitcherSettings,
	SWITCHER_DEFAULTS,
} from "../client/modules/obs/switcher_settings";

test("switcher settings apply only valid supplied values to a copy", () => {
	const base = {
		...SWITCHER_DEFAULTS,
		scenes: { normal: "Live", low: "Backup", offline: "Offline" },
	};
	const next = mergeSwitcherSettings(base, {
		autoSwitch: false,
		logToFile: "false",
		retryAttempts: 100,
		pollIntervalMs: 199,
		triggers: { low: 0, offline: -1, rtt: Infinity },
		scenes: { low: "", offline: null },
		optionalScenes: { privacy: "Privacy" },
	});

	expect(next).toEqual({
		...base,
		autoSwitch: false,
		retryAttempts: 100,
		triggers: { ...base.triggers, low: 0 },
		scenes: { ...base.scenes, low: "" },
		optionalScenes: { ...base.optionalScenes, privacy: "Privacy" },
	});
	expect(base.scenes.low).toBe("Backup");
	expect(base.triggers.low).toBe(500);
	expect(base.optionalScenes.privacy).toBe("");
});
