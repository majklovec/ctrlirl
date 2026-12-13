/*
 * The overlays editor API (`Overlays.api`, the store entry the routes call)
 * and the token endpoints: the status and body of every refusal, and which
 * frames each change publishes, in order. test/overlays.test.ts covers the
 * same store end to end over HTTP and WebSocket.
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
import {
	ApiError,
	createOverlays,
	type Overlays,
} from "../server/pages/overlays/backend/registry";

/** The error body; its `code` is also the HTTP status. */
const refusal = (error: string, code: number) => ({ ok: false, error, code });

const LIST = "editor overlays.overlays";
const EDITOR = "editor overlays.overlay";
const RUNTIME = "runtime overlays.overlay";

const element = (id: string, extra: Record<string, unknown> = {}) => ({
	id,
	name: id,
	type: "text",
	transform: { x: 0, y: 0, width: 100, height: 100, rotation: 0, opacity: 1 },
	visible: true,
	locked: false,
	parentId: null,
	bindings: {},
	props: { text: "Live" },
	...extra,
});
const boundTo = (variableId: string) => ({
	bindings: { "props.text": { kind: "variable", variableId } },
});

describe("overlays API", () => {
	let auth: Awaited<ReturnType<typeof createAuth>>;
	let overlays: Overlays;
	/** `editor|runtime <event>` of every published frame, in order. */
	const published: string[] = [];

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
		return overlays.api(req, new URL(req.url), project);
	};
	const expectRefusal = async (
		res: Response | Promise<Response>,
		error: string,
		code: number,
	) => {
		const response = await res;
		expect(await response.json()).toEqual(refusal(error, code));
		expect(response.status).toBe(code);
	};
	/** A fresh overlay of `project`; the frames of its creation are dropped. */
	const create = async (name: string, project = "alice") => {
		const res = await call("POST", "/api/overlays", { name }, project);
		expect(res.status).toBe(201);
		const { id } = (await res.json()) as { id: string };
		published.length = 0;
		return { id, path: `/api/overlays/${id}` };
	};
	const addVariable = async (path: string, body: Record<string, unknown>) => {
		const res = await call("POST", `${path}/variables`, body);
		expect(res.status).toBe(201);
		published.length = 0;
		return ((await res.json()) as { variable: { id: string } }).variable.id;
	};
	const stored = async (path: string) =>
		((await (await call("GET", path)).json()) as { overlay: unknown }).overlay;

	beforeAll(async () => {
		auth = await createAuth({ noAuth: false, databaseFile: ":memory:" });
		overlays = createOverlays({
			db: auth.db,
			databaseFile: ":memory:",
			publish: (topic, message) => {
				const { event } = JSON.parse(message) as { event: string };
				published.push(
					`${topic.startsWith("dashboards:") ? "editor" : "runtime"} ${event}`,
				);
			},
		});
	});
	beforeEach(() => {
		published.length = 0;
	});
	afterAll(() => {
		auth.db?.$client.close();
	});

	test("a path or method outside the API is refused with its status", async () => {
		const { path } = await create("Routes");
		for (const [method, target, error, code] of [
			["GET", "/api/overlays/a%20b", "Not found", 404],
			["GET", `${path}/other`, "Not found", 404],
			["GET", `${path}/elements/a/b`, "Not found", 404],
			["GET", `/api/overlays/${"a".repeat(65)}`, "Not found", 404],
			["PUT", "/api/overlays", "Method not allowed", 405],
			["DELETE", "/api/overlays", "Method not allowed", 405],
			["POST", path, "Method not allowed", 405],
			["PATCH", path, "Method not allowed", 405],
			["GET", `${path}/duplicate`, "Method not allowed", 405],
			["POST", `${path}/export`, "Method not allowed", 405],
			["GET", `${path}/canvas`, "Method not allowed", 405],
			["GET", `${path}/elements`, "Method not allowed", 405],
			["PUT", `${path}/elements/e1`, "Method not allowed", 405],
			["DELETE", `${path}/elements`, "Method not allowed", 405],
			["GET", `${path}/variables`, "Method not allowed", 405],
			["PUT", `${path}/variables`, "Method not allowed", 405],
			["DELETE", `${path}/variables`, "Method not allowed", 405],
			["POST", `${path}/variables/v1`, "Method not allowed", 405],
			["GET", "/api/overlays/import", "Method not allowed", 405],
			// The method is checked before the overlay is looked up.
			["GET", "/api/overlays/nope/duplicate", "Method not allowed", 405],
		] as const)
			await expectRefusal(call(method, target), error, code);
		expect(published).toEqual([]);
	});

	test("an unknown overlay, and another project's, is a 404", async () => {
		const { path } = await create("Mine");
		for (const project of ["alice", "bob"]) {
			const target = project === "alice" ? "/api/overlays/nope" : path;
			for (const [method, sub, body] of [
				["GET", "", undefined],
				["PUT", "", { name: "x" }],
				["DELETE", "", undefined],
				["POST", "/duplicate", undefined],
				["GET", "/export", undefined],
				["PUT", "/canvas", { canvas: { width: 1280, height: 720 } }],
				["PUT", "/elements", { element: element("e1") }],
				["DELETE", "/elements/e1", undefined],
				["POST", "/variables", { name: "v" }],
				["PUT", "/variables/v1", { name: "v" }],
				["DELETE", "/variables/v1", undefined],
			] as const)
				await expectRefusal(
					call(method, `${target}${sub}`, body, project),
					"Unknown overlay",
					404,
				);
		}
		expect(published).toEqual([]);
	});

	test("refuses invalid input, naming the reason", async () => {
		const { path } = await create("Strict");
		const title = await addVariable(path, { name: "title" });
		const count = await addVariable(path, { name: "count", type: "number" });
		for (const [method, sub, body, error] of [
			["PUT", "", [], "body must be an object"],
			["PUT", "", {}, "overlay patch needs name or elements"],
			["PUT", "", { name: "  " }, "overlay patch needs name or elements"],
			["PUT", "", { name: 7, elements: [] }, "overlay name is empty"],
			["PUT", "", { elements: {} }, "elements must be an array"],
			["PUT", "/canvas", {}, "canvas must have integer width/height"],
			["PUT", "/elements", {}, "element is required"],
			["PUT", "/elements", { element: [] }, "element is required"],
			[
				"PUT",
				"/elements",
				{ element: element("e1", boundTo("nope")) },
				"element binds to an unknown variable",
			],
			[
				"POST",
				"/variables",
				{ name: "1st" },
				"Variable needs a unique name [a-zA-Z_][a-zA-Z0-9_]*",
			],
			[
				"POST",
				"/variables",
				{ name: "title" },
				"Variable needs a unique name [a-zA-Z_][a-zA-Z0-9_]*",
			],
			[
				"POST",
				"/variables",
				{ name: "n", type: "number", value: "abc" },
				"n must be a finite number",
			],
			[
				"POST",
				"/variables",
				{ name: "c", type: "color", value: "red" },
				"c must be #rrggbb",
			],
			[
				"PUT",
				`/variables/${count}`,
				{ name: "title" },
				"Invalid or duplicate name",
			],
			["PUT", `/variables/${count}`, { name: "" }, "Invalid or duplicate name"],
			["PUT", `/variables/${count}`, { type: "nope" }, "Invalid type"],
			[
				"PUT",
				`/variables/${count}`,
				{ value: "abc" },
				"count must be a finite number",
			],
		] as const)
			await expectRefusal(call(method, `${path}${sub}`, body), error, 400);

		for (const [method, sub, error] of [
			["DELETE", "/elements/nope", "Unknown element"],
			["PUT", "/variables/nope", "Unknown variable"],
			["DELETE", "/variables/nope", "Unknown variable"],
		] as const)
			await expectRefusal(call(method, `${path}${sub}`, {}), error, 404);

		expect(published).toEqual([]);
		expect(await stored(path)).toMatchObject({
			name: "Strict",
			elements: [],
			variables: [
				{ id: title, name: "title", type: "string", value: "" },
				{ id: count, name: "count", type: "number", value: 0 },
			],
		});
	});

	test("a body that is not JSON is an internal error, except where it has a default or its own message", async () => {
		const { path } = await create("Parsed");
		const variable = await addVariable(path, { name: "v" });
		for (const [method, sub] of [
			["PUT", ""],
			["PUT", "/canvas"],
			["PUT", "/elements"],
			["POST", "/variables"],
			["PUT", `/variables/${variable}`],
		]) {
			const res = await call(method, `${path}${sub}`, "{nope");
			expect(res.status).toBe(500);
			expect(await res.json()).toEqual({
				ok: false,
				error: expect.any(String),
				code: 500,
			});
		}
		await expectRefusal(
			call("POST", "/api/overlays/import", "{nope"),
			"body must be valid JSON",
			400,
		);
		expect(published).toEqual([]);

		// A new overlay takes the default name instead.
		const unnamed = await call("POST", "/api/overlays", "{nope");
		expect(unnamed.status).toBe(201);
		expect(await unnamed.json()).toMatchObject({
			overlay: { name: "Overlay" },
		});
	});

	test("an import must be an overlay file of a known schema", async () => {
		for (const [body, error] of [
			[[], "overlay is not a JSON object"],
			[{}, "overlay has no schemaVersion"],
			[
				{ schemaVersion: 99 },
				"overlay is schemaVersion 99; this control server is too old to load it",
			],
			[{ schemaVersion: 2 }, "canvas must have integer width/height"],
		] as const)
			await expectRefusal(
				call("POST", "/api/overlays/import", body),
				error,
				400,
			);
		expect(published).toEqual([]);
	});

	test("each change publishes its frames in a fixed order", async () => {
		const created = await call("POST", "/api/overlays", { name: "Feed" });
		const { id } = (await created.json()) as { id: string };
		const path = `/api/overlays/${id}`;
		expect(published).toEqual([LIST, EDITOR, RUNTIME]);

		const steps: [string, string, unknown, string[]][] = [
			["PUT", "", { name: "Renamed" }, [LIST, EDITOR, RUNTIME]],
			["PUT", "", { elements: [element("e1")] }, [LIST, EDITOR, RUNTIME]],
			["PUT", "/elements", { element: element("e2") }, [LIST, EDITOR, RUNTIME]],
			["DELETE", "/elements/e2", undefined, [LIST, EDITOR, RUNTIME]],
			// The canvas and the variables are not part of the list rows.
			[
				"PUT",
				"/canvas",
				{ canvas: { width: 1280, height: 720 } },
				[EDITOR, RUNTIME],
			],
			["POST", "/variables", { name: "v" }, [EDITOR, RUNTIME]],
			["GET", "", undefined, []],
			["GET", "/export", undefined, []],
			["POST", "/duplicate", undefined, [LIST, EDITOR, RUNTIME]],
		];
		for (const [method, sub, body, frames] of steps) {
			published.length = 0;
			const res = await call(method, `${path}${sub}`, body);
			expect(res.status).toBeLessThan(300);
			expect(published).toEqual(frames);
		}

		const { variables } = (await stored(path)) as {
			variables: { id: string }[];
		};
		for (const [method, body] of [
			["PUT", { value: "x" }],
			["DELETE", undefined],
		] as const) {
			published.length = 0;
			await call(method, `${path}/variables/${variables[0].id}`, body);
			expect(published).toEqual([EDITOR, RUNTIME]);
		}

		published.length = 0;
		const exported = await (await call("GET", `${path}/export`)).json();
		const imported = await call("POST", "/api/overlays/import", exported);
		expect(imported.status).toBe(201);
		expect(published).toEqual([LIST, EDITOR, RUNTIME]);

		// A deleted overlay only refreshes the list.
		published.length = 0;
		expect((await call("DELETE", path)).status).toBe(200);
		expect(published).toEqual([LIST]);
	});

	test("the token endpoints publish one frame pair per batch, an event only to the runtime", async () => {
		const { id, path } = await create("Tokens");
		await addVariable(path, { name: "count", type: "number" });
		await addVariable(path, { name: "live", type: "boolean" });

		expect(
			overlays.setVariables("alice", id, { count: "5", live: "1" }),
		).toEqual({
			status: 200,
			body: {
				ok: true,
				variables: [
					expect.objectContaining({ name: "count", value: 5 }),
					expect.objectContaining({ name: "live", value: true }),
				],
			},
		});
		expect(published).toEqual([EDITOR, RUNTIME]);

		published.length = 0;
		expect(overlays.triggerEvent("alice", id, "go", { count: "9" })).toEqual({
			status: 200,
			body: { ok: true, name: "go" },
		});
		expect(published).toEqual(["runtime overlays.event"]);
		// The event's values travel with the frame; they are not applied.
		expect(await stored(path)).toMatchObject({
			variables: [{ value: 5 }, { value: true }],
		});

		published.length = 0;
		expect(overlays.applyEventValues(id, { count: "9" })).toBe(true);
		expect(published).toEqual([EDITOR, RUNTIME]);

		published.length = 0;
		expect(overlays.setVariables("bob", id, { count: 1 })).toBeNull();
		expect(overlays.triggerEvent("bob", id, "go", {})).toBeNull();
		expect(overlays.mapHistory("bob", id)).toBeNull();
		expect(overlays.applyEventValues("nope", { count: 1 })).toBe(false);
		expect(overlays.applyEventValues(id, {})).toBe(false);
		for (const [values, error, code] of [
			[{}, "at least one variable is required", 400],
			[{ nope: 1 }, "Unknown variable", 404],
			[{ count: "abc" }, "count must be a finite number", 400],
			[{ live: "maybe" }, "live must be true or false", 400],
		] as const) {
			let thrown: unknown;
			try {
				overlays.setVariables("alice", id, values);
			} catch (err) {
				thrown = err;
			}
			expect(thrown).toBeInstanceOf(ApiError);
			expect(thrown).toMatchObject({ message: error, code });
		}
		expect(published).toEqual([]);
	});

	test("a batch with one bad value applies none of its values", async () => {
		const { id, path } = await create("Batch");
		await addVariable(path, { name: "count", type: "number" });
		await addVariable(path, { name: "tint", type: "color" });
		expect(() =>
			overlays.setVariables("alice", id, { count: 5, tint: "red" }),
		).toThrow("tint must be #rrggbb");
		expect(await stored(path)).toMatchObject({
			variables: [{ value: 0 }, { value: "#ffffff" }],
		});
	});

	test("a save refused by the overlay check stays in memory and blocks later changes", async () => {
		const { path } = await create("Wedged");
		await expectRefusal(
			call("PUT", path, { elements: [element("e1", boundTo("nope"))] }),
			"overlay Wedged: binding to unknown variable nope",
			400,
		);
		expect(published).toEqual([]);

		// Pinned as it behaves today: the refused elements and the bumped
		// revision are what the editor reads back, and every later change of
		// this overlay fails the same check until the elements are replaced.
		expect(await stored(path)).toMatchObject({
			elements: [{ id: "e1", bindings: boundTo("nope").bindings }],
			rev: 1,
		});
		await expectRefusal(
			call("POST", `${path}/variables`, { name: "v" }),
			"overlay Wedged: binding to unknown variable nope",
			400,
		);
		expect(
			auth.db?.$client
				.query("SELECT data FROM overlays WHERE id = ?")
				.get(path.split("/").at(-1) as string),
		).toMatchObject({ data: expect.stringContaining('"elements":[]') });

		const repaired = await call("PUT", path, { elements: [] });
		expect(repaired.status).toBe(200);
		expect(await repaired.json()).toMatchObject({
			overlay: { elements: [], rev: 2 },
		});
	});

	test("a variable update refused for its value keeps the name and type it had already applied", async () => {
		const { path } = await create("Half");
		const variable = await addVariable(path, { name: "live", type: "boolean" });
		await expectRefusal(
			call("PUT", `${path}/variables/${variable}`, {
				name: "tint",
				type: "color",
				value: "red",
			}),
			"tint must be #rrggbb",
			400,
		);
		expect(published).toEqual([]);
		expect(await stored(path)).toMatchObject({
			variables: [{ id: variable, name: "tint", type: "color", value: false }],
		});
	});

	test("a project is limited to fifty overlays, however they are made", async () => {
		let source = "";
		for (let i = 0; i < 50; i++)
			source = (await create(`Bulk ${i}`, "carol")).path;
		const exported = await (
			await call("GET", `${source}/export`, undefined, "carol")
		).json();

		for (const [target, body] of [
			["/api/overlays", { name: "One more" }],
			[`${source}/duplicate`, undefined],
			["/api/overlays/import", exported],
		] as const)
			await expectRefusal(
				call("POST", target, body, "carol"),
				"Too many overlays",
				400,
			);
		expect(overlays.overlaysFor("carol")).toHaveLength(50);
		expect(published).toEqual([]);
	});
});
