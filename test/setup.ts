import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import "../shared/log_sink";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stateDir = mkdtempSync(join(tmpdir(), "ctrlirl-tests-"));
process.env.CONFIG_FILE = join(stateDir, "config.json");
process.env.STATE_FILE = join(stateDir, "state.json");

afterAll(() => {
	rmSync(stateDir, { recursive: true, force: true });
});
