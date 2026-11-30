/*
 * Browser-safe logger for the modems module: `modems.ts` (and its
 * autodial/keepalive helpers) are reachable from the browser-target
 * frontend bundle (frontend.tsx imports `ratLabel` from it), where pino is
 * unavailable. These log through the shared sink registry instead — the
 * process entry points register the pino-backed sink, so on-device the
 * lines land in the same `[modems]` section as everything else.
 */
import { logToSink } from "../../../shared/log_registry";

export const log = {
	info: (msg: string) => logToSink("modems", "info", msg),
	warn: (msg: string) => logToSink("modems", "warn", msg),
};
