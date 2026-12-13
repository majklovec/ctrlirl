import { ApiError } from "../../shared/params";
import { isPlainObject } from "../../shared/util";

/** The shared JSON error body, with the HTTP status mirroring its `code`. */
export function jsonError(error: string, code: number): Response {
	return Response.json({ ok: false, error, code }, { status: code });
}

/** The JSON 404 of the API routes (pages use the plain-text one in shared/http). */
export function notFound(): Response {
	return jsonError("Not found", 404);
}

/** A thrown error as the shared JSON shape: an `ApiError` keeps its code, anything else is a 500. */
export function apiErrorResponse(err: unknown): Response {
	return jsonError(
		err instanceof Error ? err.message : "Internal error",
		err instanceof ApiError ? err.code : 500,
	);
}

/** Leave missing-field errors to the route so its API contract stays intact. */
export async function readJsonObject(
	request: Request,
): Promise<Record<string, unknown> | null> {
	const body: unknown = await request.json().catch(() => null);
	return isPlainObject(body) ? body : null;
}

/** Run a handler and map thrown errors to the shared JSON API shape. */
export function apiGuard(
	fn: () => Response | Promise<Response>,
): Promise<Response> {
	return Promise.resolve().then(fn).catch(apiErrorResponse);
}

type JsonResult = { status?: number; body: Record<string, unknown> };

/** Serialize a JSON route result and map thrown errors to the shared API shape. */
export function jsonRoute(
	fn: () => JsonResult | Promise<JsonResult>,
): Promise<Response> {
	return apiGuard(async () => {
		const result = await fn();
		return Response.json(result.body, { status: result.status ?? 200 });
	});
}
