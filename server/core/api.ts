import { ApiError } from "../../shared/params";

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
