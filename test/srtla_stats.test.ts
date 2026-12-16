import { describe, expect, test } from "bun:test";
import { coderSrtlaStats } from "@shared/srtla";

const snapshot = (uplink: Record<string, unknown>) =>
	coderSrtlaStats({ mode: "enhanced", uplinks: [uplink] });

describe("coderSrtlaStats link mapping", () => {
	test("the uplink score comes from the sink's weight", () => {
		const stats = snapshot({
			ip: "10.0.0.2",
			rtt_ms: 42,
			in_flight: 3,
			window: 20,
			weight: 5923.6,
			established: true,
			bitrate_bps: 125000,
		});
		expect(stats?.links[0]?.score).toBe(5923.6);
	});

	test("classic mode reports no score", () => {
		const stats = snapshot({
			ip: "10.0.0.3",
			rtt_ms: 0,
			in_flight: 0,
			window: 1,
			weight: 0,
		});
		expect(stats?.links[0]?.score).toBeUndefined();
	});
});
