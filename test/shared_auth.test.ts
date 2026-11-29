import { describe, expect, it } from "bun:test";
import { cookieValue } from "../shared/auth";

describe("shared auth helpers", () => {
	it("reads the named cookie while preserving equals signs in its value", () => {
		const req = new Request("http://localhost", {
			headers: { cookie: "other=one; session=abc=def; empty=   " },
		});

		expect(cookieValue(req, "session")).toBe("abc=def");
		expect(cookieValue(req, "empty")).toBeNull();
		expect(cookieValue(req, "missing")).toBeNull();
	});
});
