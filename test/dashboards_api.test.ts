/*
 * The dashboards editor API (`dashApi`, the store entry the routes call):
 * the body of every refusal, and what each change publishes and in which
 * order. test/control_server_domains.test.ts covers the happy paths.
 */
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	test,
} from "bun:test";
import { createAuth } from "../server/core/auth/auth";
import { createDashboards } from "../server/pages/dashboards/backend/registry";
import { destroyWidgetHub } from "../shared/registry";

/** Refusals travel in a 200 body; `code` carries what the status would be. */
const refusal = (error: string, code: number) => ({ ok: false, error, code });

describe("dashboards API", () => {
	let auth: Awaited<ReturnType<typeof createAuth>>;
	let dashboards: ReturnType<typeof createDashboards>;
	let channelsChanged: (projectIds: string[]) => void = () => {};
	/** `<topic> <event>` of every published frame, in order. */
	const published: string[] = [];
	const frames: { topic: string; data: unknown }[] = [];

	/** `body` is sent as JSON; a string is sent as it is. */
	const call = (
		method: string,
		path: string,
		body?: unknown,
		project = "alice",
	) => {
		const req = new Request(`http://localhost${path}`, {
			method,
			...(body === undefined
				? {}
				: { body: typeof body === "string" ? body : JSON.stringify(body) }),
		});
		return dashboards.dashApi(req, new URL(req.url), project);
	};
	const create = async (name: string, widgets: unknown[] = []) => {
		const res = await call("POST", "/api/dashboards", { name, widgets });
		expect(res.status).toBe(201);
		const { dashboard } = (await res.json()) as {
			dashboard: { id: string; version: number };
		};
		published.length = 0;
		frames.length = 0;
		return dashboard;
	};

	beforeAll(async () => {
		auth = await createAuth({ noAuth: false, databaseFile: ":memory:" });
		dashboards = createDashboards({
			db: auth.db,
			databaseFile: ":memory:",
			publish: (topic, message) => {
				const frame = JSON.parse(message) as { event: string; data: unknown };
				published.push(`${topic} ${frame.event}`);
				frames.push({ topic, data: frame.data });
			},
			ownsDevice: (id, project) => id === "relay" && project === "alice",
			deviceExists: (id) => id === "relay" || id === "foreign",
			projectChannels: {
				list: () => [],
				onChanged: (cb) => {
					channelsChanged = cb;
					return () => {};
				},
			},
		});
	});
	beforeEach(() => {
		published.length = 0;
		frames.length = 0;
	});
	afterAll(() => {
		destroyWidgetHub();
		auth.db?.$client.close();
	});

	test("refuses a dashboard that cannot be created, naming the reason", async () => {
		const relay = { type: "modems", deviceId: "relay" };
		for (const [body, error] of [
			[{}, "Dashboard needs a name"],
			[[], "Dashboard needs a name"],
			['"a JSON string"', "Dashboard needs a name"],
			[{ name: "  " }, "Dashboard needs a name"],
			[{ name: 7 }, "Dashboard needs a name"],
			[{ name: "A" }, "widgets is required"],
			[{ name: "A", widgets: {} }, "widgets is required"],
			[{ name: "A", widgets: [{ type: "nope" }] }, "Unknown widget type: nope"],
			[{ name: "A", widgets: [null] }, "Unknown widget type: undefined"],
			[
				{ name: "A", widgets: [{ type: "modems", deviceId: 5 }] },
				"Widget deviceId must be a string",
			],
			[{ name: "A", widgets: [{ type: "modems" }] }, "Widget needs a deviceId"],
			[
				{ name: "A", widgets: [{ type: "modems", deviceId: "" }] },
				"Widget needs a deviceId",
			],
			[
				{ name: "A", widgets: [{ type: "modems", deviceId: "foreign" }] },
				"Device not available: foreign",
			],
			[
				{ name: "A", widgets: [{ type: "modems", deviceId: "gone" }] },
				"Device not available: gone",
			],
			[{ name: "A", widgets: [{ ...relay, x: "a" }] }, "x must be an integer"],
			[{ name: "A", widgets: [{ ...relay, y: 1.5 }] }, "y must be an integer"],
			[
				{ name: "A", widgets: [{ ...relay, w: "wide" }] },
				"w must be an integer",
			],
			// Number(null) is 0: an integer, but not a positive size.
			[
				{ name: "A", widgets: [{ ...relay, w: null }] },
				"Widget position/size must be positive",
			],
			[{ name: "A", widgets: [{ ...relay, h: {} }] }, "h must be an integer"],
			[
				{ name: "A", widgets: [{ ...relay, x: -1 }] },
				"Widget position/size must be positive",
			],
			[
				{ name: "A", widgets: [{ ...relay, h: 0 }] },
				"Widget position/size must be positive",
			],
			[
				{ name: "A", widgets: [{ ...relay, x: 10, w: 4 }] },
				"Widget extends past the grid",
			],
			[
				{ name: "A", widgets: [{ ...relay, config: {} }] },
				"The modems widget accepts no config",
			],
			[
				{ name: "A", widgets: [{ type: "chat", config: { nope: "x" } }] },
				"Unknown config field: nope",
			],
			[{ name: "A", color: 5, widgets: [] }, "color must be a string"],
			[
				{ name: "A", color: "red", widgets: [] },
				"color must be a six-digit hexadecimal color",
			],
		] as const) {
			const res = await call("POST", "/api/dashboards", body);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(refusal(error, 400));
		}
		expect(dashboards.dashboardsFor("alice")).toEqual([]);
		expect(published).toEqual([]);
	});

	test("a body that is not JSON, or is JSON null, is an internal error in the body", async () => {
		const dashboard = await create("Parsed");
		for (const [method, path] of [
			["POST", "/api/dashboards"],
			["PUT", `/api/dashboards/${dashboard.id}`],
		]) {
			for (const body of ["{nope", "null"]) {
				const res = await call(method, path, body);
				expect(res.status).toBe(200);
				expect(await res.json()).toEqual({
					ok: false,
					error: expect.any(String),
					code: 500,
				});
			}
		}
		expect(published).toEqual([]);
		await call("DELETE", `/api/dashboards/${dashboard.id}`);
	});

	test("an unknown dashboard, path or method is reported in the body", async () => {
		const dashboard = await create("Known");
		const item = `/api/dashboards/${dashboard.id}`;
		for (const [method, path, error, code, project] of [
			["PATCH", "/api/dashboards", "Method not allowed", 405],
			["DELETE", "/api/dashboards", "Method not allowed", 405],
			["PATCH", item, "Method not allowed", 405],
			["POST", item, "Method not allowed", 405],
			["GET", `${item}/duplicate`, "Method not allowed", 405],
			["DELETE", `${item}/duplicate`, "Method not allowed", 405],
			// The method is checked before the dashboard is looked up.
			["GET", "/api/dashboards/nope/duplicate", "Method not allowed", 405],
			["GET", "/api/dashboards/nope", "Unknown dashboard", 404],
			["PUT", "/api/dashboards/nope", "Unknown dashboard", 404],
			["DELETE", "/api/dashboards/nope", "Unknown dashboard", 404],
			["POST", "/api/dashboards/nope/duplicate", "Unknown dashboard", 404],
			// Another project's dashboard does not exist for this one.
			["GET", item, "Unknown dashboard", 404, "bob"],
			["PUT", item, "Unknown dashboard", 404, "bob"],
			["DELETE", item, "Unknown dashboard", 404, "bob"],
			["POST", `${item}/duplicate`, "Unknown dashboard", 404, "bob"],
			["GET", `${item}/other`, "Not found", 404],
			["GET", `${item}/duplicate/again`, "Not found", 404],
			["GET", "/api/dashboards/a%20b", "Not found", 404],
			["GET", `/api/dashboards/${"a".repeat(65)}`, "Not found", 404],
		] as const) {
			const res = await call(
				method,
				path,
				method === "PUT" ? { name: "x" } : undefined,
				project,
			);
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual(refusal(error, code));
		}
		expect(published).toEqual([]);
		await call("DELETE", item);
	});

	test("a save needs a name and the current version", async () => {
		const dashboard = await create("Versioned");
		const item = `/api/dashboards/${dashboard.id}`;

		const unnamed = await call("PUT", item, { name: "", widgets: [] });
		expect(unnamed.status).toBe(200);
		expect(await unnamed.json()).toEqual(
			refusal("Dashboard needs a name", 400),
		);

		// The name is checked before the version; a missing version conflicts.
		for (const version of [undefined, 9, "1.5", null]) {
			const res = await call("PUT", item, {
				name: "Changed",
				widgets: [],
				version,
			});
			expect(res.status).toBe(409);
			expect(await res.json()).toMatchObject({
				ok: false,
				error: "version conflict",
				current: { id: dashboard.id, name: "Versioned", version: 1 },
			});
		}

		// The version is compared as a number, so its string form is accepted.
		const saved = await call("PUT", item, {
			name: "Changed",
			widgets: [],
			version: "1",
		});
		expect(saved.status).toBe(200);
		expect(await saved.json()).toMatchObject({
			ok: true,
			dashboard: { name: "Changed", version: 2 },
		});
		await call("DELETE", item);
	});

	test("a rejected save keeps the name and colour it had already applied, in memory only", async () => {
		const dashboard = await create("Before");
		const item = `/api/dashboards/${dashboard.id}`;

		const rejected = await call("PUT", item, {
			name: "After",
			color: "#00ff00",
			widgets: [{ type: "nope" }],
			version: 1,
		});
		expect(await rejected.json()).toEqual(
			refusal("Unknown widget type: nope", 400),
		);
		expect(published).toEqual([]);

		expect(dashboards.dashboardById(dashboard.id)).toMatchObject({
			name: "After",
			color: "#00ff00",
			version: 1,
			widgets: [],
		});
		expect(
			auth.db?.$client
				.query("SELECT name, color, version FROM dashboards WHERE id = ?")
				.get(dashboard.id),
		).toEqual({ name: "Before", color: null, version: 1 });
		await call("DELETE", item);
	});

	test("a channel widget needs no device and gets its declared config", async () => {
		const res = await call("POST", "/api/dashboards", {
			name: "Channels",
			widgets: [{ id: "chat", type: "chat", deviceId: "ignored", x: 2 }],
		});
		expect(res.status).toBe(201);
		const { dashboard } = (await res.json()) as {
			dashboard: { id: string; widgets: Record<string, unknown>[] };
		};
		expect(dashboard.widgets).toEqual([
			{
				id: "chat",
				deviceId: "ignored",
				type: "chat",
				name: "chat",
				x: 2,
				y: 0,
				w: expect.any(Number),
				h: expect.any(Number),
				visible: false,
				config: expect.any(Object),
			},
		]);
		expect(
			Object.values(dashboard.widgets[0].config as Record<string, string>),
		).toEqual(Object.keys(dashboard.widgets[0].config as object).map(() => ""));
		await call("DELETE", `/api/dashboards/${dashboard.id}`);
	});

	test("every change publishes the widget snapshot, then the dashboard", async () => {
		const created = await call("POST", "/api/dashboards", {
			name: "Published",
			widgets: [],
		});
		const { dashboard } = (await created.json()) as {
			dashboard: { id: string };
		};
		const item = `/api/dashboards/${dashboard.id}`;
		expect(published).toEqual([
			"widgets:hub widget.snapshot",
			"dashboards:alice dashboards.changed",
		]);
		expect(frames[1].data).toMatchObject({ id: dashboard.id, version: 1 });

		published.length = 0;
		frames.length = 0;
		await call("PUT", item, { name: "Published", widgets: [], version: 1 });
		expect(published).toEqual([
			"widgets:hub widget.snapshot",
			"dashboards:alice dashboards.changed",
		]);
		expect(frames[1].data).toMatchObject({ id: dashboard.id, version: 2 });

		published.length = 0;
		frames.length = 0;
		const duplicated = await call("POST", `${item}/duplicate`);
		const copy = ((await duplicated.json()) as { dashboard: { id: string } })
			.dashboard;
		expect(published).toEqual([
			"widgets:hub widget.snapshot",
			"dashboards:alice dashboards.changed",
		]);
		expect(frames[1].data).toMatchObject({
			id: copy.id,
			name: "Published (copy)",
			version: 1,
		});

		published.length = 0;
		frames.length = 0;
		await call("DELETE", item);
		expect(published).toEqual([
			"widgets:hub widget.snapshot",
			"dashboards:alice dashboards.changed",
		]);
		expect(frames[1].data).toEqual({ id: dashboard.id, deleted: true });

		// A read publishes nothing.
		published.length = 0;
		await call("GET", "/api/dashboards");
		await call("GET", `/api/dashboards/${copy.id}`);
		expect(published).toEqual([]);
		await call("DELETE", `/api/dashboards/${copy.id}`);
	});

	test("a change of the project channels re-syncs the hub and tells each project", () => {
		channelsChanged(["alice", "bob"]);
		expect(published).toEqual([
			"widgets:hub widget.snapshot",
			"channels:alice project.channels",
			"channels:bob project.channels",
		]);
		expect(frames[1].data).toEqual({ channels: [] });
	});
});
