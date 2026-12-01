/*
 * warn+ → Sentry forwarding (shared/log_sentry.ts).
 *
 * Spins up a local envelope sink, points the real @sentry/bun client at it
 * over an http:// DSN, and asserts what the bridge does with the process
 * log: warn becomes a breadcrumb, error/fatal become events, info/debug
 * produce nothing. The first call also exercises the no-DSN no-op path
 * (the SDK client is null until init).
 */
import { afterAll, describe, expect, test } from "bun:test";
import * as Sentry from "@sentry/bun";
import { enableSentryLogForwarding } from "../shared/log_sentry";
import { logger } from "../shared/logger";

const envelopes: string[] = [];
let server: ReturnType<typeof Bun.serve> | null = null;
const savedDsn = process.env.SENTRY_DSN;

afterAll(async () => {
	server?.stop(true);
	server = null;
	// Send what is left, then stop the transport so no request outlives us.
	await Sentry.flush(2_000);
	Sentry.close(2_000);
	if (savedDsn === undefined) delete process.env.SENTRY_DSN;
	else process.env.SENTRY_DSN = savedDsn;
});

/**
 * Split a raw envelope body into items. Line 1 is the envelope header, then
 * each item is a plain-JSON header line followed by its JSON payload line.
 */
function items(
	body: string,
): { type?: string; payload: Record<string, unknown> }[] {
	const lines = body.split("\n").filter((line) => line);
	const out: { type?: string; payload: Record<string, unknown> }[] = [];
	for (let i = 1; i + 1 < lines.length; i += 2) {
		const header = JSON.parse(lines[i] as string) as { type?: string };
		const payload = JSON.parse(lines[i + 1] as string) as Record<
			string,
			unknown
		>;
		out.push({ type: header.type, payload });
	}
	return out;
}

describe("log_sentry bridge", () => {
	test("enable before sentry init is a no-op", () => {
		// No DSN, no client: the bridge must bail without subscribing.
		expect(Sentry.getClient()).not.toBeDefined();
		enableSentryLogForwarding();
		expect(Sentry.getClient()).not.toBeDefined();
	});

	test("warn → breadcrumb, error → event, info → nothing", async () => {
		server = Bun.serve({
			port: 0,
			async fetch(req) {
				const body = await req.text();
				if (req.method === "POST") envelopes.push(body);
				return new Response("ok");
			},
		});
		const dsn = `http://testkey@127.0.0.1:${server.port}/1`;
		Sentry.init({ dsn, environment: "test" });
		enableSentryLogForwarding();

		logger.info("sentry-test info line");
		await Sentry.flush(500);
		expect(envelopes).toHaveLength(0);

		logger.warn("sentry-test warn line");
		// Breadcrumbs ride on the next event; no standalone envelope yet.
		await Sentry.flush(500);
		expect(envelopes).toHaveLength(0);

		logger.error({ section: "test" }, "sentry-test error line");
		await Sentry.flush(2_000);
		expect(envelopes).toHaveLength(1);

		const eventItems = items(envelopes[0] as string).filter(
			(item) => item.type === "event",
		);
		expect(eventItems).toHaveLength(1);
		const event = eventItems[0].payload as {
			message: string;
			breadcrumbs?: { category: string; message: string }[];
		};
		expect(event.message).toBe("sentry-test error line");
		const crumbs =
			event.breadcrumbs?.filter((b) => b.message === "sentry-test warn line") ??
			[];
		expect(crumbs).toHaveLength(1);
		expect(crumbs[0]?.category).toBe("process.log");

		// The info line must not have been captured anywhere.
		expect(envelopes.join("")).not.toContain("sentry-test info line");
	});
});
