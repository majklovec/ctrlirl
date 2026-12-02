#!/usr/bin/env bun
/*
 * ctrlirl control server: browser sessions, per-user devices and dashboards.
 * Devices connect with `client/backend/client.ts --remote ws(s)://host:port/device`.
 *
 * Usage: bun server/main.ts --port 8090
 */
// Sentry first: the SDK must hook process-level handlers before any other
// module loads (no-op without SENTRY_DSN). Works for `bun run` and the
// compiled binary alike.
import "./instrument";
// Point the shared log sink at pino (no-op in the browser bundle, which
// never imports this file).
import "../shared/log_sink";
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { appCli, appVersion, integer } from "../shared/args";
import { ensureGeneratedManifests } from "../shared/generated_manifests";
import { enableSentryLogForwarding } from "../shared/log_sentry";
import { appPath } from "../shared/paths";
import { logger } from "./logger";

// Child-process environment (apt/dpkg, ffmpeg, ...) is pinned: fixed
// locale, non-interactive dpkg prompts.
process.env["LANG"] = "C.UTF-8";
process.env["LANGUAGE"] = "C";
process.env["DEBIAN_FRONTEND"] = "noninteractive";

// generated/ first: the application graph statically imports the manifests.
await ensureGeneratedManifests();
const { createControlServer } = await import("./core/app");

const serverCli = await appCli({
	port: {
		type: "number",
		env: "SERVER_PORT",
		default: 8090,
		coerce: integer(1, 65535),
		describe: "HTTP port",
	},
	host: {
		type: "string",
		env: "SERVER_HOST",
		default: "0.0.0.0",
		describe: "Bind address",
	},
	"no-auth": {
		type: "boolean",
		env: "NO_AUTH",
		default: false,
		describe: "Disable login (anyone can register and control devices)",
	},
	db: {
		type: "string",
		env: "DB_FILE",
		default: "database.sqlite",
		describe: "SQLite database file",
	},
	storage: {
		type: "string",
		env: "STORAGE_DIR",
		default: "assets",
		describe: "Asset storage directory",
	},
});

const {
	port: PORT,
	host: HOST,
	"no-auth": NO_AUTH,
	db: DB_FILE,
	storage: STORAGE_DIR,
} = serverCli
	.scriptName("server")
	.usage(
		`$0 [options]\nversion: ${await appVersion}\n\nEvery option also reads its env var (CLI > env > default).`,
	)
	.help()
	.alias("h", "help")
	.parseSync();

/**
 * A fresh storage dir (a bind-mounted volume in Docker/Nomad) has no overlay
 * templates: seed it once from the templates shipped with the app
 * (assets/overlay_templates in the repo and the image). A directory the user
 * already owns — even an emptied one — is never re-seeded.
 */
function seedOverlayTemplates(destDir: string) {
	const seedDir = appPath("assets/overlay_templates");
	if (existsSync(destDir) || !existsSync(seedDir)) return;
	mkdirSync(destDir, { recursive: true });
	for (const entry of readdirSync(seedDir, { withFileTypes: true }))
		if (entry.isFile() && entry.name.endsWith(".html"))
			copyFileSync(join(seedDir, entry.name), join(destDir, entry.name));
}
seedOverlayTemplates(join(STORAGE_DIR, "overlay_templates"));

// Forward warn+ process logs to Sentry (no-op without SENTRY_DSN; the SDK
// was initialized at import time above in ./instrument).
enableSentryLogForwarding();

const app = await createControlServer({
	hostname: HOST,
	port: PORT,
	noAuth: NO_AUTH,
	databaseFile: DB_FILE,
	storageDir: STORAGE_DIR,
});

const port = app.server?.port;
if (port === undefined)
	throw new Error("Elysia failed to start the control server");
logger.info(`ctrlirl control server on http://${HOST}:${port}/`);
logger.info(`database: ${DB_FILE}`);
logger.info(`Relays connect with: --remote ws://<this-host>:${port}/device`);
if (NO_AUTH)
	logger.warn(
		"WARNING: --no-auth — anyone can register devices and control them.",
	);
