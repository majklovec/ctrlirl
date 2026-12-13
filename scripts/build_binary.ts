/**
 * Builds compiled Bun binaries with the Sentry orchestrion build-time
 * transform, so diagnostics-channel tracing works in the binaries (no
 * "No diagnostics-channel injection" warning at runtime).
 *
 * Same output flags as the previous `bun build --compile` CLI invocation:
 * --compile --minify --sourcemap --format=esm --bytecode
 *
 * Usage: bun scripts/build_binary.ts client | server
 */
import { sentryOrchestrionPlugin } from "@sentry/server-utils/orchestrion/bun";

type Job = { entrypoint: string; outfile: string; target?: "bun-linux-arm64" };
const which = process.argv[2];
const targets: Record<string, Job[]> = {
	client: [
		{ entrypoint: "./client/backend/client.ts", outfile: "dist/client" },
		{
			entrypoint: "./client/backend/client.ts",
			outfile: "dist/client-arm",
			target: "bun-linux-arm64",
		},
	],
	server: [{ entrypoint: "./server/main.ts", outfile: "dist/server" }],
};
const jobs = targets[which];
if (!jobs) {
	process.exit(1);
}

let failed = false;
for (const job of jobs) {
	const result = await Bun.build({
		entrypoints: [job.entrypoint],
		// Bun API compile options (equivalent of the CLI flags)
		compile: {
			outfile: job.outfile,
			...(job.target ? { target: job.target } : {}),
		},
		minify: true,
		sourcemap: true,
		format: "esm",
		bytecode: true,
		plugins: [sentryOrchestrionPlugin()],
	});
	if (!result.success) {
		failed = true;
		continue;
	}
	for (const log of result.logs ?? []) {
		// surface build diagnostics (incl. Sentry plugin notes) in CI logs
		if (log.level === "warning" || log.level === "error") {
			console.warn(`${log.level}: ${log.message}`);
		}
	}
	console.log(`built ${job.outfile}`);
}
if (failed) process.exit(1);
