/*
 * HTTP contracts of the templates page API (/api/templates): the list and
 * detail shapes, the create / save / delete outcomes, and the error body and
 * status of every refusal.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { starterTemplate } from "../server/pages/templates/backend/registry";
import {
	api,
	type ControlServer,
	registerAndLogin,
	startControlServer,
} from "./fixtures/control_server";

/** The JSON error body, whose `code` mirrors the HTTP status. */
const failure = (error: string, code: number) => ({ ok: false, error, code });

/** A document that meets the template contract. */
const document = (title: string) => `<!doctype html>
<html>
  <head>
    <meta name="name" content="overlay.tpl.pinned" />
    <style>
      :root { --accent: #ff0000; --gap: 4px; }
    </style>
  </head>
  <body>
    <section><h1 data-bind="heading">${title}</h1><p data-bind="note"></p></section>
  </body>
</html>
`;

describe("templates API", () => {
	let server: ControlServer;
	let cookie: string;
	const call = (
		path: string,
		options: { method?: string; body?: unknown } = {},
	) => api(server.baseUrl, path, { ...options, cookie });
	const fileOf = (id: string) =>
		join(server.storageDir, "overlay_templates", `${id}.html`);

	beforeAll(async () => {
		server = await startControlServer();
		cookie = await registerAndLogin(server.baseUrl, "alice", "password-1234");
	});
	afterAll(() => server?.stop());

	test("needs a session", async () => {
		const page = await api(server.baseUrl, "/templates/");
		expect(page.status).toBe(302);
		expect(page.headers.get("location")).toBe("/login?next=%2Ftemplates%2F");

		for (const [method, path] of [
			["GET", "/api/templates"],
			["GET", "/api/templates/brb"],
			["POST", "/api/templates"],
			["PUT", "/api/templates/brb"],
			["DELETE", "/api/templates/brb"],
		]) {
			const res = await api(server.baseUrl, path, { method });
			expect(res.status).toBe(401);
			expect(await res.text()).toBe("Authentication required\n");
		}
		expect(existsSync(fileOf("brb"))).toBe(true);
	});

	test("serves the editor page", async () => {
		const page = await call("/templates/");
		expect(page.status).toBe(200);
		expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
	});

	test("lists the seeded templates as summaries, sorted by id", async () => {
		const res = await call("/api/templates");
		expect(res.status).toBe(200);
		const { templates } = (await res.json()) as {
			templates: Record<string, unknown>[];
		};
		expect(templates.map((t) => t.id)).toEqual([
			"brb",
			"corner_brackets",
			"goal_bar",
			"lower_third_bar",
			"music_viz",
			"starting_soon",
			"webcam_frame",
		]);
		const html = readFileSync(fileOf("brb"), "utf8");
		expect(templates[0]).toEqual({
			id: "brb",
			name: "overlay.tpl.brb",
			size: Buffer.byteLength(html),
			updatedAt: expect.any(Number),
			vars: [
				["--accent", "#6c5ce7"],
				["--bg", "rgba(15, 15, 25, 0.96)"],
				["--text", "#ffffff"],
				["--padding", "80px"],
				["--glow", "0.18"],
			],
			binds: ["title", "subtitle"],
			valid: true,
		});
	});

	test("returns one template as its summary plus the file content", async () => {
		const res = await call("/api/templates/brb");
		expect(res.status).toBe(200);
		const html = readFileSync(fileOf("brb"), "utf8");
		expect(await res.json()).toEqual({
			template: {
				id: "brb",
				name: "overlay.tpl.brb",
				size: Buffer.byteLength(html),
				updatedAt: expect.any(Number),
				vars: expect.any(Array),
				binds: ["title", "subtitle"],
				valid: true,
				html,
			},
		});
	});

	test("a missing template and a malformed path are JSON 404s", async () => {
		const missing = await call("/api/templates/nope");
		expect(missing.status).toBe(404);
		expect(await missing.json()).toEqual(
			failure("Template nope not found", 404),
		);

		for (const [method, path] of [
			["GET", "/api/templates/Bad-Id"],
			["GET", "/api/templates/a/b"],
			["PUT", "/api/templates/Bad-Id"],
			["DELETE", "/api/templates/Bad-Id"],
		]) {
			const res = await call(path, {
				method,
				...(method === "PUT" ? { body: { html: "x" } } : {}),
			});
			expect(res.status).toBe(404);
			expect(await res.json()).toEqual(failure("Not found", 404));
		}

		// A method without a route falls through to the server's plain 404.
		const patched = await call("/api/templates/brb", {
			method: "PATCH",
			body: {},
		});
		expect(patched.status).toBe(404);
		expect(await patched.text()).toBe("Not found\n");
	});

	test("creates from the starter document when no html is given", async () => {
		const res = await call("/api/templates", { body: { id: "fresh" } });
		expect(res.status).toBe(201);
		const html = starterTemplate("fresh");
		expect(await res.json()).toEqual({
			template: {
				id: "fresh",
				name: "overlay.tpl.fresh",
				size: Buffer.byteLength(html),
				updatedAt: expect.any(Number),
				vars: [
					["--accent", "#6c5ce7"],
					["--bg", "rgba(15, 15, 25, 0.92)"],
					["--text", "#ffffff"],
				],
				binds: ["title"],
				valid: true,
				html,
			},
		});
		expect(readFileSync(fileOf("fresh"), "utf8")).toBe(html);

		// An empty html counts as absent.
		const empty = await call("/api/templates", {
			body: { id: "fresh_empty", html: "" },
		});
		expect(empty.status).toBe(201);
		expect(readFileSync(fileOf("fresh_empty"), "utf8")).toBe(
			starterTemplate("fresh_empty"),
		);
	});

	test("creates from the given document", async () => {
		const html = document("Pinned");
		const res = await call("/api/templates", { body: { id: "given", html } });
		expect(res.status).toBe(201);
		expect(await res.json()).toEqual({
			template: {
				id: "given",
				name: "overlay.tpl.pinned",
				size: Buffer.byteLength(html),
				updatedAt: expect.any(Number),
				vars: [
					["--accent", "#ff0000"],
					["--gap", "4px"],
				],
				binds: ["heading", "note"],
				valid: true,
				html,
			},
		});
		expect(readFileSync(fileOf("given"), "utf8")).toBe(html);
	});

	test("refuses a create without an id, with a bad id, a taken id or a broken document", async () => {
		for (const [body, error, code] of [
			[{}, "id is required", 400],
			[null, "id is required", 400],
			[{ id: 7 }, "id is required", 400],
			[
				{ id: "Bad Id" },
				"Template ids are lowercase letters, digits and underscores",
				400,
			],
			[
				{ id: "_leading" },
				"Template ids are lowercase letters, digits and underscores",
				400,
			],
			[{ id: "brb" }, "Template brb already exists", 409],
			[
				{ id: "broken", html: "<p>" },
				'the document is missing <meta name="name">',
				400,
			],
			[
				{ id: "broken", html: `${document("x")}<script>1</script>` },
				"the document contains a <script> tag",
				400,
			],
			[
				{
					id: "broken",
					html: document("x").replace("overlay.tpl.pinned", " "),
				},
				"the name meta is empty",
				400,
			],
			[
				{
					id: "broken",
					html: document("x").replace(/<style>[\s\S]*<\/style>/, ""),
				},
				"the document is missing a <style> block",
				400,
			],
			[
				{
					id: "broken",
					html: document("x").replace("</body>", "<section></section></body>"),
				},
				"the document must contain exactly one <section> (found 2)",
				400,
			],
		] as const) {
			const res = await call("/api/templates", { body });
			expect(res.status).toBe(code);
			expect(await res.json()).toEqual(failure(error, code));
		}
		expect(existsSync(fileOf("broken"))).toBe(false);
	});

	test("saves a document and serves it to the runtime at once", async () => {
		await call("/api/templates", { body: { id: "saved" } });
		const html = document("Saved");
		const res = await call("/api/templates/saved", {
			method: "PUT",
			body: { html },
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({
			template: { id: "saved", name: "overlay.tpl.pinned", html },
		});
		expect(readFileSync(fileOf("saved"), "utf8")).toBe(html);

		const served = await api(server.baseUrl, "/overlay_templates/saved.html");
		expect(served.status).toBe(200);
		expect(await served.text()).toBe(html);
	});

	test("refuses a save without html, of a missing template or of a broken document", async () => {
		const before = readFileSync(fileOf("brb"), "utf8");
		for (const [path, body, error, code] of [
			["/api/templates/brb", {}, "html is required", 400],
			["/api/templates/brb", null, "html is required", 400],
			["/api/templates/brb", { html: "" }, "html is required", 400],
			["/api/templates/brb", { html: 7 }, "html is required", 400],
			[
				"/api/templates/brb",
				{ html: "<p>" },
				'the document is missing <meta name="name">',
				400,
			],
			// The missing template is reported before its document is checked.
			["/api/templates/nope", { html: "<p>" }, "Template nope not found", 404],
		] as const) {
			const res = await call(path, { method: "PUT", body });
			expect(res.status).toBe(code);
			expect(await res.json()).toEqual(failure(error, code));
		}
		expect(readFileSync(fileOf("brb"), "utf8")).toBe(before);
		expect(existsSync(fileOf("nope"))).toBe(false);
	});

	test("deletes a template once", async () => {
		await call("/api/templates", { body: { id: "doomed" } });
		const removed = await call("/api/templates/doomed", { method: "DELETE" });
		expect(removed.status).toBe(200);
		expect(await removed.json()).toEqual({ ok: true });
		expect(existsSync(fileOf("doomed"))).toBe(false);

		const again = await call("/api/templates/doomed", { method: "DELETE" });
		expect(again.status).toBe(404);
		expect(await again.json()).toEqual(
			failure("Template doomed not found", 404),
		);
	});

	test("lists a file that breaks the contract as invalid, with the reason", async () => {
		await Bun.write(fileOf("handmade"), "<section>only</section>");
		const res = await call("/api/templates/handmade");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({
			template: {
				id: "handmade",
				name: "",
				size: 23,
				updatedAt: expect.any(Number),
				vars: [],
				binds: [],
				valid: false,
				error: 'the document is missing a non-empty <meta name="name">',
				html: "<section>only</section>",
			},
		});
	});
});
