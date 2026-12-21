/*
 * HTTP contracts of the page routes that the per-page tests leave open:
 * the device pages and their viewer socket route, the metrics endpoint's
 * auth, the live feed's access checks, the assets API's legacy bodies, and
 * the validation errors that some routes still answer as a bare 500.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
	api,
	type ControlServer,
	connectDevice,
	createProject,
	invitationCode,
	joinProject,
	openSocket,
	projectToken,
	registerAndLogin,
	startControlServer,
} from "./fixtures/control_server";

const PASSWORD = "password-1234";

/** The shared JSON error body, with the status mirroring its `code`. */
const failure = (error: string, code: number) => ({ ok: false, error, code });

describe("page route contracts", () => {
	let server: ControlServer;
	/** Owner and viewer of `shared`; `dave` has no project; `erin` owns `other`. */
	let alice: string;
	let carol: string;
	let dave: string;
	let erin: string;
	let shared: string;
	let other: string;
	let sharedToken: string;
	const sockets: WebSocket[] = [];

	const as = (
		cookie: string | undefined,
		path: string,
		options: { method?: string; body?: unknown } = {},
	) => api(server.baseUrl, path, { ...options, cookie });
	const expectPlain = async (
		res: Response | Promise<Response>,
		status: number,
		body: string,
	) => {
		const response = await res;
		expect(await response.text()).toBe(body);
		expect(response.status).toBe(status);
		expect(response.headers.get("content-type")).toBe(
			"text/plain;charset=utf-8",
		);
	};
	const expectFailure = async (
		res: Response | Promise<Response>,
		error: string,
		code: number,
	) => {
		const response = await res;
		expect(await response.json()).toEqual(failure(error, code));
		expect(response.status).toBe(code);
	};
	/** The names of the page bundles an HTML response loads. */
	const pagesOf = async (res: Response | Promise<Response>) => {
		const response = await res;
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe(
			"text/html; charset=utf-8",
		);
		const html = await response.text();
		return [
			...new Set(
				[...html.matchAll(/\/assets\/([A-Za-z_]+)-[a-z0-9]+\.js/g)].map(
					(match) => match[1],
				),
			),
		].sort();
	};

	beforeAll(async () => {
		server = await startControlServer();
		const { baseUrl } = server;
		alice = await registerAndLogin(baseUrl, "alice", PASSWORD);
		const account = async (name: string) =>
			registerAndLogin(
				baseUrl,
				name,
				PASSWORD,
				await invitationCode(baseUrl, alice),
			);
		carol = await account("carol");
		dave = await account("dave");
		erin = await account("erin");
		shared = await createProject(baseUrl, alice, "Shared");
		other = await createProject(baseUrl, erin, "Other");
		await joinProject(baseUrl, alice, shared, "viewer", carol);
		sharedToken = await projectToken(baseUrl, alice, shared);

		const relay = await connectDevice(baseUrl, sharedToken, "relay-1");
		const fresh = await connectDevice(
			baseUrl,
			sharedToken,
			"fresh-1",
			"encoder",
		);
		const foreign = await connectDevice(
			baseUrl,
			await projectToken(baseUrl, erin, other),
			"other-1",
		);
		sockets.push(relay, fresh, foreign);
		const status = (setupRequired: boolean) =>
			JSON.stringify({
				type: "event",
				event: "status",
				data: { setupRequired, modules: {} },
			});
		relay.send(status(false));
		fresh.send(status(true));
		// The statuses are applied once the list reports them.
		for (let attempt = 0; attempt < 100; attempt++) {
			const list = (await (await as(alice, "/api/devices")).json()) as {
				statusAt?: number;
			}[];
			if (list.length === 2 && list.every((device) => device.statusAt)) return;
			await Bun.sleep(20);
		}
		throw new Error("The devices did not report their status");
	});
	afterAll(async () => {
		for (const socket of sockets) socket.close();
		await server?.stop();
	});

	describe("device pages", () => {
		test("a device path without its trailing slash redirects permanently", async () => {
			for (const [path, location] of [
				["/d/relay-1", "/d/relay-1/"],
				["/d/relay-1/settings", "/d/relay-1/settings/"],
				["/d/relay-1/setup", "/d/relay-1/setup/"],
			]) {
				const res = await as(alice, path);
				expect(res.status).toBe(308);
				expect(res.headers.get("location")).toBe(location);
			}
		});

		test("serve the page the path and the device's state call for", async () => {
			expect(await pagesOf(as(alice, "/d/relay-1/"))).toEqual(["index"]);
			expect(await pagesOf(as(alice, "/d/relay-1/settings/"))).toEqual([
				"index",
				"settings",
			]);
			expect(await pagesOf(as(alice, "/d/relay-1/setup/"))).toEqual([
				"index",
				"setup",
			]);
			// A device that still needs its setup opens it, unless `?ui` asks
			// for the main page.
			expect(await pagesOf(as(alice, "/d/fresh-1/"))).toEqual([
				"index",
				"setup",
			]);
			expect(await pagesOf(as(alice, "/d/fresh-1/?ui"))).toEqual(["index"]);
			// A module's own page, with or without the trailing slash.
			for (const path of [
				"/d/relay-1/pipelines/new/",
				"/d/relay-1/pipelines/new",
			])
				expect(await pagesOf(as(alice, path))).toEqual([
					"index",
					"pipelineedit",
				]);
			// A viewer reads; the method is not looked at.
			expect(await pagesOf(as(carol, "/d/relay-1/"))).toEqual(["index"]);
			expect(
				await pagesOf(as(alice, "/d/relay-1/", { method: "POST" })),
			).toEqual(["index"]);
		});

		test("an unknown device, another project's device and an unknown page are a plain 404", async () => {
			for (const path of [
				"/d/unknown",
				"/d/unknown/",
				"/d/unknown/settings/",
				"/d/unknown/pipelines/new/",
				"/d/other-1/",
				"/d/relay-1/nope",
				"/d/relay-1/settings/more",
				"/d/",
			])
				await expectPlain(as(alice, path), 404, "Not found\n");
			await expectPlain(as(erin, "/d/relay-1/"), 404, "Not found\n");
		});

		test("a device id outside the allowed characters is a plain 400", async () => {
			for (const path of [
				"/d/bad%20id/",
				"/d/%ZZ/",
				"/d/%ZZ/pipelines/new/",
				`/d/${"x".repeat(65)}/`,
			])
				await expectPlain(as(alice, path), 400, "Invalid device id\n");
		});

		test("the project is checked before the device", async () => {
			await expectFailure(
				as(alice, `/d/relay-1/?project=${other}`),
				`Project ${other} not found`,
				404,
			);
			await expectFailure(
				as(dave, "/d/relay-1/"),
				"User dave has no projects",
				404,
			);
			const anonymous = await as(undefined, "/d/relay-1/");
			expect(anonymous.status).toBe(302);
			expect(anonymous.headers.get("location")).toBe(
				"/login?next=%2Fd%2Frelay-1%2F",
			);
		});
	});

	describe("the device viewer socket route", () => {
		test("asks a signed-in member for the upgrade", async () => {
			for (const [cookie, path, method] of [
				[alice, "/d/relay-1/ws", "GET"],
				[alice, "/d/relay-1/ws/", "GET"],
				[carol, "/d/relay-1/ws", "GET"],
				[alice, "/d/relay-1/ws", "POST"],
			]) {
				const res = await as(cookie, path, { method });
				expect(res.headers.get("upgrade")).toBe("websocket");
				await expectPlain(res, 426, "Expected a WebSocket upgrade\n");
			}
		});

		test("refuses a device the project does not have, a bad id and a foreign origin", async () => {
			await expectPlain(as(alice, "/d/unknown/ws"), 404, "Not found\n");
			await expectPlain(as(alice, "/d/other-1/ws"), 404, "Not found\n");
			await expectPlain(as(erin, "/d/relay-1/ws"), 404, "Not found\n");
			await expectPlain(
				as(alice, "/d/bad%20id/ws"),
				400,
				"Invalid device id\n",
			);
			await expectPlain(as(alice, "/d/%ZZ/ws"), 400, "Invalid device id\n");
			await expectFailure(
				as(alice, `/d/relay-1/ws?project=${other}`),
				`Project ${other} not found`,
				404,
			);
			await expectPlain(
				api(server.baseUrl, "/d/relay-1/ws", {
					cookie: alice,
					headers: { origin: "http://evil.example" },
				}),
				403,
				"Origin not allowed\n",
			);
			const anonymous = await as(undefined, "/d/relay-1/ws");
			expect(anonymous.status).toBe(302);
			expect(anonymous.headers.get("location")).toBe(
				"/login?next=%2Fd%2Frelay-1%2Fws",
			);
		});

		test("a user without a project gets a bare 500 (the lookup throws outside the guard)", async () => {
			const res = await as(dave, "/d/relay-1/ws");
			expect(res.status).toBe(500);
			expect(await res.text()).toBe("User dave has no projects");
		});

		test("a member's socket opens with the device, its log and its status", async () => {
			const socket = await openSocket(server.baseUrl, "/d/relay-1/ws", {
				cookie: carol,
			});
			sockets.push(socket);
			const events: string[] = [];
			await new Promise<void>((resolve) => {
				socket.addEventListener("message", (message) => {
					events.push(
						(JSON.parse(String(message.data)) as { event: string }).event,
					);
					if (events.length === 3) resolve();
				});
			});
			expect(events).toEqual(["device", "log", "status"]);

			await expect(
				openSocket(server.baseUrl, "/d/relay-1/ws", { cookie: erin }),
			).rejects.toThrow("refused");
		});
	});

	describe("the live feed", () => {
		test("pulls project channels and widget history without opening a socket", async () => {
			for (const [cookie, project, channel] of [
				[alice, shared, "fixture-shared"],
				[erin, other, "fixture-other"],
			]) {
				const channels = await as(cookie, `/api/projects/${project}/channels`, {
					method: "PATCH",
					body: { channels: [{ platform: "kick", channel }] },
				});
				expect(channels.status).toBe(200);
				const dashboard = await as(
					cookie,
					`/api/dashboards?project=${project}`,
					{
						method: "POST",
						body: {
							name: "Snapshot fixture",
							widgets: [{ type: "lastchatters" }],
						},
					},
				);
				expect(dashboard.status).toBe(201);
			}

			const path = `/api/dashboards/widgets/snapshot?project=${shared}`;
			const snapshot = await as(carol, path);
			expect(snapshot.status).toBe(200);
			const body = await snapshot.json();
			expect(body.channels).toEqual([
				{ platform: "kick", channel: "fixture-shared" },
			]);
			expect(body.widgets.lastchatters).toEqual({ "kick:fixture-shared": [] });
			const foreign = await as(
				carol,
				`/api/dashboards/widgets/snapshot?project=${other}`,
			);
			expect(foreign.status).toBe(404);
			expect((await as(undefined, path)).status).toBe(401);
		});

		const opened = async (cookie: string, path: string) => {
			const socket = await openSocket(server.baseUrl, path, { cookie });
			sockets.push(socket);
			const events: string[] = [];
			let closed = "";
			socket.addEventListener("message", (message) =>
				events.push(
					(JSON.parse(String(message.data)) as { event: string }).event,
				),
			);
			socket.addEventListener("close", (event) => {
				closed = `${event.code} ${event.reason}`;
			});
			await Bun.sleep(200);
			return { events, closed };
		};

		test("sends a member the four snapshots of the project", async () => {
			expect(await opened(carol, `/dashboards/ws?project=${shared}`)).toEqual({
				events: [
					"widget.snapshot",
					"project.channels",
					"dashboards.snapshot",
					"devices.snapshot",
				],
				closed: "",
			});
		});

		test("closes on a project the user cannot read", async () => {
			expect(await opened(erin, `/dashboards/ws?project=${shared}`)).toEqual({
				events: [],
				closed: "1008 Access denied",
			});
		});

		test("stays open and silent for a user without a project", async () => {
			expect(await opened(dave, "/dashboards/ws")).toEqual({
				events: [],
				closed: "",
			});
		});

		test("refuses a foreign origin before the upgrade", async () => {
			await expect(
				openSocket(server.baseUrl, "/dashboards/ws", {
					cookie: alice,
					origin: "http://evil.example",
				}),
			).rejects.toThrow("refused");
		});
	});

	describe("the metrics endpoint", () => {
		test("needs a project token, as a bearer header or a query parameter", async () => {
			for (const [path, headers] of [
				["/metrics", {}],
				["/metrics?token=nope", {}],
				["/metrics", { authorization: "Bearer nope" }],
				// A session is not a token.
				["/metrics", { cookie: alice }],
			] as const) {
				const res = await api(server.baseUrl, path, { headers });
				expect(res.status).toBe(401);
				expect(await res.json()).toEqual({ ok: false, error: "Unauthorized" });
			}
			for (const [path, headers] of [
				["/metrics", { authorization: `Bearer ${sharedToken}` }],
				["/metrics", { authorization: `bearer  ${sharedToken}` }],
				[`/metrics?token=${sharedToken}`, {}],
				// The header wins over the query; a non-bearer header is skipped.
				["/metrics?token=nope", { authorization: `Bearer ${sharedToken}` }],
				[`/metrics?token=${sharedToken}`, { authorization: "Basic abc" }],
			] as const) {
				const res = await api(server.baseUrl, path, { headers });
				expect(res.status).toBe(200);
				expect(res.headers.get("content-type")).toBe(
					"text/plain; version=0.0.4; charset=utf-8",
				);
				expect(await res.text()).toContain("ctrlirl_server_info{");
			}
		});
	});

	describe("the assets API", () => {
		test("answers a malformed id with a 404 inside a 200 body", async () => {
			for (const [method, path] of [
				["PATCH", "/api/assets/folders/bad%20id"],
				["PATCH", "/api/assets/folders/a/b"],
				["DELETE", "/api/assets/folders/bad%20id"],
				["GET", "/api/assets/file-meta/bad%20id"],
				["GET", "/api/assets/file-meta/a/b"],
				["GET", "/api/assets/files/bad%20id"],
				["PATCH", "/api/assets/files/bad%20id"],
				["DELETE", "/api/assets/files/bad%20id"],
			]) {
				const res = await as(alice, path, {
					method,
					...(method === "PATCH" ? { body: { name: "x" } } : {}),
				});
				expect(await res.json()).toEqual(failure("Not found", 404));
				expect(res.status).toBe(200);
			}
			// A well-formed id that names nothing is a real 404.
			await expectFailure(
				as(alice, "/api/assets/folders/nope", { method: "DELETE" }),
				"Folder not found",
				404,
			);
			await expectFailure(
				as(alice, "/api/assets/files/nope"),
				"File not found",
				404,
			);
		});

		test("a new folder without a parent id is a bare 500, whoever asks", async () => {
			for (const cookie of [alice, carol, dave])
				for (const body of [{ name: "No parent" }, { parentId: 7 }, null]) {
					const res = await as(cookie, "/api/assets/folders", {
						method: "POST",
						body,
					});
					expect(res.status).toBe(500);
					expect(await res.text()).toBe("parentId is required");
				}
		});

		test("a refused upload is a bare 500 with the reason", async () => {
			const root = (
				(await (await as(alice, "/api/assets/folders")).json()) as {
					folders: { id: string }[];
				}
			).folders[0].id;
			const upload = (cookie: string, fields: [string, string | File][]) => {
				const form = new FormData();
				for (const [name, value] of fields) form.append(name, value);
				return fetch(`${server.baseUrl}/api/assets/files`, {
					method: "POST",
					headers: { cookie },
					body: form,
				});
			};
			const file = new File([new Uint8Array(4)], "a.png", {
				type: "image/png",
			});

			const json = await as(alice, "/api/assets/files", {
				body: { folderId: root },
			});
			expect(json.status).toBe(500);
			expect(await json.text()).toBe("Expected a multipart form body");

			for (const [cookie, fields, reason] of [
				[alice, [["files", file]], "folderId is required"],
				[alice, [["folderId", root]], "No files to upload"],
				[
					alice,
					[
						["folderId", root],
						["files", "not a file"],
					],
					"No files to upload",
				],
				[
					alice,
					[
						["folderId", "nope"],
						["files", file],
					],
					"Folder not found",
				],
				// A role or project refusal is not mapped to its status either.
				[
					carol,
					[
						["folderId", root],
						["files", file],
					],
					"Requires the editor or owner role",
				],
				[
					dave,
					[
						["folderId", root],
						["files", file],
					],
					"User dave has no projects",
				],
			] as [string, [string, string | File][], string][]) {
				const res = await upload(cookie, fields);
				expect(res.status).toBe(500);
				expect(await res.text()).toBe(reason);
			}

			const stored = await upload(alice, [
				["folderId", root],
				["files", file],
			]);
			expect(stored.status).toBe(200);
			expect(await stored.json()).toMatchObject({
				files: [{ folderId: root, name: "a.png", size: 4 }],
			});
		});
	});

	describe("the projects API", () => {
		test("a member id that is not a positive integer is a bare 500 on a role change, a 400 on a removal", async () => {
			for (const id of ["abc", "0", "-1", "1.5"]) {
				const changed = await as(
					alice,
					`/api/projects/${shared}/members/${id}`,
					{
						method: "PATCH",
						body: { role: "viewer" },
					},
				);
				expect(changed.status).toBe(500);
				expect(await changed.text()).toBe("userId must be a positive integer");

				await expectFailure(
					as(alice, `/api/projects/${shared}/members/${id}`, {
						method: "DELETE",
					}),
					"userId must be a positive integer",
					400,
				);
			}
		});
	});
});
