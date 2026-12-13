import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { provisionDevice, systemUserName } from "../client/backend/provision";

const restores: (() => void)[] = [];
afterEach(() => {
	for (const restore of restores.splice(0).reverse()) restore();
});

describe("systemUserName", () => {
	test("normalizes a web username into a safe login name", () => {
		expect(systemUserName("Alice.Smith")).toBe("alicesmith");
		expect(systemUserName("jan_novák")).toBe("jan_novak"); // NFKD strips diacritics
		expect(systemUserName("user-name")).toBe("user-name");
		expect(systemUserName("!!!")).toBe("");
	});
});

describe("provisionDevice", () => {
	test("never touches the host when not running as root", async () => {
		// Tests run unprivileged: provisioning must skip, not spawn anything.
		const result = await provisionDevice({
			username: "tester",
			password: "secret-password",
			hostname: "test-device",
			timezone: "Europe/Prague",
		});
		if (process.getuid?.() === 0) return; // running as root: nothing to assert
		expect(result.skipped).toBe("not-root");
		expect(result.user).toBeUndefined();
		expect(result.hostnameApplied).toBe(false);
	});

	test("applies hostname files under CTRLIRL_ROOT_OVERRIDE when root", async () => {
		if (process.getuid?.() !== 0) return; // only meaningful as root
		const root = mkdtempSync(join(tmpdir(), "ctrlirl-provision-"));
		process.env.CTRLIRL_ROOT_OVERRIDE = root;
		restores.push(() => {
			delete process.env.CTRLIRL_ROOT_OVERRIDE;
			rmSync(root, { recursive: true, force: true });
		});
		const result = await provisionDevice({
			username: "tester",
			password: "secret-password",
			hostname: "test-device",
		});
		expect(result.warnings).toEqual([]);
	});
});
