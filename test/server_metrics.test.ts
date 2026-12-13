/*
 * The control server's request-duration recording (server/core/metrics.ts):
 * which requests are observed, how they are labelled, and that a request the
 * hooks never finish is not kept alive.
 */
import { beforeAll, describe, expect, test } from "bun:test";
import { Elysia } from "elysia";
import {
	instrumentServerApp,
	registerServerMetrics,
	renderServerMetrics,
} from "../server/core/metrics";

const COUNT = "ctrlirl_server_request_duration_seconds_count";

/** The histogram's `_count` lines of the routes under `prefix`, sorted. */
function observed(prefix: string): string[] {
	return renderServerMetrics()
		.split("\n")
		.filter(
			(line) =>
				line.startsWith(`${COUNT}{`) && line.includes(`route="${prefix}`),
		)
		.map((line) => line.slice(COUNT.length))
		.sort();
}

/** An app with the hooks installed first, as server/core/app.ts does. */
function instrumentedApp(): Elysia {
	const app = new Elysia();
	instrumentServerApp(app);
	return app;
}

const get = (
	app: { handle(request: Request): Promise<Response> },
	path: string,
) => app.handle(new Request(`http://localhost${path}`));

beforeAll(() => {
	registerServerMetrics("test");
});

describe("request durations", () => {
	test("are labelled with the method, the masked route and the status", async () => {
		const app = instrumentedApp()
			.get("/labels/:id", () => "plain")
			.get("/labels/made/:id", () => new Response("made", { status: 201 }))
			.post("/labels/json", () => ({ ok: true }))
			.use(new Elysia().get("/labels/plugin", () => "composed"));

		await get(app, "/labels/42");
		await get(app, "/labels/0123456789abcdef");
		await get(app, "/labels/3f2b8c1e-aaaa-4bbb-8ccc-0123456789ab");
		await get(app, "/labels/name");
		await get(app, "/labels/made/7");
		await get(app, "/labels/plugin");
		await app.handle(
			new Request("http://localhost/labels/json", { method: "POST" }),
		);

		// Only a handler that returns a Response carries its status; any
		// other return value is recorded as status "0".
		expect(observed("/labels/")).toEqual([
			'{method="GET",route="/labels/:id",status="0"} 3',
			'{method="GET",route="/labels/made/:id",status="201"} 1',
			'{method="GET",route="/labels/name",status="0"} 1',
			'{method="GET",route="/labels/plugin",status="0"} 1',
			'{method="POST",route="/labels/json",status="0"} 1',
		]);
	});

	test("skip a handler that throws and a path no route matches", async () => {
		const app = instrumentedApp().get("/skipped/boom", () => {
			throw new Error("boom");
		});

		expect((await get(app, "/skipped/boom")).status).toBe(500);
		expect((await get(app, "/skipped/missing")).status).toBe(404);

		expect(observed("/skipped/")).toEqual([]);
	});

	test("do not keep a request alive when its handler throws", async () => {
		const app = instrumentedApp().get("/retained/boom", () => {
			throw new Error("boom");
		});
		const requests: WeakRef<Request>[] = [];
		for (let i = 0; i < 200; i++) {
			const request = new Request("http://localhost/retained/boom");
			requests.push(new WeakRef(request));
			await (await app.handle(request)).text();
		}

		// A WeakRef's target survives the job that created it.
		await Bun.sleep(1);
		Bun.gc(true);

		const alive = requests.filter((ref) => ref.deref() !== undefined).length;
		expect(alive).toBeLessThan(requests.length / 2);
	});
});
