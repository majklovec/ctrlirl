import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listDir } from "../client/modules/systeminfo/helpers";

test("telemetry lists visible entries in order and tolerates missing directories", async () => {
	const dir = await mkdtemp(join(tmpdir(), "ctrlirl-systeminfo-"));
	try {
		for (const name of ["sensor2", ".hidden", "sensor1"]) {
			await mkdir(join(dir, name));
		}
		expect(await listDir(dir)).toEqual(["sensor1", "sensor2"]);
		expect(await listDir(join(dir, "missing"))).toEqual([]);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});
