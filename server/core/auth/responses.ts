/*
 * Response helpers of the auth endpoints. Their error body is
 * `{ ok: false, error }` without a `code` field — it predates, and differs
 * from, the `{ ok, error, code }` shape of the page APIs (core/api.ts).
 */

export const fail = (error: string, status: number): Response =>
	Response.json({ ok: false, error }, { status });

export const invalidJson = (): Response => fail("Invalid JSON", 400);

/**
 * The fields of a JSON request body; `null` when the body is not JSON or is
 * the JSON `null`. Any other non-object value (a number, a string, an array)
 * simply has none of the expected fields.
 */
export async function jsonFields(
	req: Request,
): Promise<Record<string, unknown> | null> {
	try {
		const body: unknown = await req.json();
		return body === null ? null : (Object(body) as Record<string, unknown>);
	} catch {
		return null;
	}
}
