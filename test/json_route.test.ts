import { describe, expect, test } from "bun:test";
import { jsonRoute } from "../server/core/api";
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
