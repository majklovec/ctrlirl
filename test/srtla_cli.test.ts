import { expect, test } from "bun:test";
import { srtlaSendFlags } from "../shared/srtla";

test("srtla_send only receives supported flags", () => {
	const options = { mode: "enhanced", quality: false } as const;
	expect(
		srtlaSendFlags(
			{ controlSocket: false, mode: false, quality: false },
			options,
			"/tmp/srtla.sock",
		),
	).toEqual([]);
	expect(
		srtlaSendFlags(
			{ controlSocket: true, mode: true, quality: true },
			options,
			"/tmp/srtla.sock",
		),
	).toEqual([
		"--control-socket",
		"/tmp/srtla.sock",
		"--mode",
		"enhanced",
		"--no-quality",
	]);
});
