import { ApiError } from "../../shared/params";
import { isPlainObject } from "../../shared/util";

export function notFound(): Response {
	return Response.json(
		{ ok: false, error: "Not found", code: 404 },
		{ status: 404 },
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
	return Promise.resolve()
		.then(fn)
		.catch((err: unknown): Response => {
			const status = err instanceof ApiError ? err.code : 500;
			return Response.json(
				{
					ok: false,
					error: err instanceof Error ? err.message : "Internal error",
					code: status,
				},
				{ status },
			);
		});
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
