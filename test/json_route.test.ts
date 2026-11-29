import { describe, expect, test } from "bun:test";
import { jsonRoute, notFound, readJsonObject } from "../server/core/api";
import { ApiError } from "../shared/params";

describe("jsonRoute", () => {
	test("serializes the returned body and status", async () => {
		const response = await jsonRoute(() => ({
			status: 201,
			body: { ok: true },
		}));

		expect(response.status).toBe(201);
		expect(await response.json()).toEqual({ ok: true });
	});

	test("JSON route body parsing accepts only objects", async () => {
		const request = (body: string) =>
			new Request("http://localhost/", { method: "POST", body });
		expect(await readJsonObject(request('{"name":"new"}'))).toEqual({
			name: "new",
		});
		for (const text of ["", "invalid", "null", "[]", "42"])
			expect(await readJsonObject(request(text))).toBeNull();
	});

	test("notFound keeps the HTTP and JSON error codes aligned", async () => {
		const response = notFound();
		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({
			ok: false,
			error: "Not found",
			code: 404,
		});
	});

	test("maps ApiError to a JSON error response", async () => {
		const response = await jsonRoute(() => {
			throw new ApiError("forbidden", 403);
		});

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({
			ok: false,
			error: "forbidden",
			code: 403,
		});
	});
});
