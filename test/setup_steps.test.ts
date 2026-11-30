import { expect, test } from "bun:test";
import { setupStepsForRole } from "../client/frontend/setup_steps";
import type { SetupInfo } from "../shared/contracts/wire";

const setupInfo: SetupInfo = {
	required: true,
	hostname: "my-device",
	color: "#336699",
	language: "en",
	roleDefinitions: [],
};

test("the wizard includes setup contributions of default-enabled modules", () => {
	expect(setupStepsForRole("encoder").map(({ id }) => id)).toEqual(["encoder"]);
	expect(setupStepsForRole("obs").map(({ id }) => id)).toEqual(["obs"]);
	expect(setupStepsForRole("ctrlink_relay")).toEqual([]);
	expect(setupStepsForRole("broadcaster")).toEqual([]);
});

test("encoder setup renders before inputs are loaded and keeps wire defaults", () => {
	const [encoder] = setupStepsForRole("encoder");
	const rendered = encoder.render("encoder", setupInfo);
	expect(rendered).toBeDefined();
	expect(JSON.stringify(rendered)).toContain('"prop":"sink"');
	expect(JSON.stringify(rendered)).toContain(
		'"pairs":[["srt","SRT"],["srtla","SRTLA"]]',
	);
	expect(encoder.isValid("encoder")).toBe(false);
	expect(encoder.config("encoder")).toMatchObject({
		sink: "srtla",
		encoderPort: 6000,
		remotePort: 6000,
		remoteHost: "",
		latency: 2000,
	});
});

test("OBS setup preserves the URL reported by the device", () => {
	const [obs] = setupStepsForRole("obs");
	expect(
		obs.render("obs", { ...setupInfo, obsUrl: " ws://localhost:4444 " }),
	).toBeDefined();
	expect(obs.isValid("obs")).toBe(true);
	expect(obs.config("obs")).toEqual({ obsUrl: "ws://localhost:4444" });
});
