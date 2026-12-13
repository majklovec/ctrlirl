/*
 * HTTP helpers shared by the device API (client/backend/api.ts) and the control server (server/main.ts).
 */
import faviconUrl from "./assets/img/favicon.ico";

export const text = (
	body: string,
	status = 200,
	headers?: HeadersInit,
): Response => new Response(`${body}\n`, { status, headers });

export const notFound = (): Response => text("Not found", 404);

/** The reply for one bundled `/assets/*` file: content-hashed chunks are
 * cached immutably; a missing name is a plain 404. */
export const assetResponse = (asset: Blob | undefined): Response =>
	asset
		? new Response(asset, {
				headers: { "cache-control": "public, max-age=31536000, immutable" },
			})
		: notFound();

export const upgradeRequired = (): Response =>
	text("Expected a WebSocket upgrade", 426, { upgrade: "websocket" });

/** The token of an `Authorization: Bearer <token>` header, `null` without one. */
export const bearerToken = (req: Request): string | null =>
	req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? null;

/**
 * Browsers always send `Origin`; reject cross-site pages so a random website cannot
 * drive the WebSocket API. Non-browser clients (no Origin) are allowed.
 */
export function originAllowed(
	req: Request,
	extra: readonly string[] = [],
): boolean {
	const origin = req.headers.get("origin");
	if (!origin || extra.includes("*") || extra.includes(origin)) return true;
	try {
		return new URL(origin).host === req.headers.get("host");
	} catch {
		return false;
	}
}

const I18N_PATH_RE = /^\/i18n\/([a-z]{2})\.json$/;

/**
 * `/i18n/<lang>.json` — the on-demand i18next bundle the browser fetches when
 * a language is selected. The path is not content-hashed, so it is served
 * `no-cache` (tiny file, revalidated on every fetch). `catalog` maps a valid
 * language code to its records (loaded on demand and cached), or null for
 * unknown codes.
 */
export async function i18nResponse(
	path: string,
	catalog: (lang: string) => Promise<Record<string, string> | null>,
): Promise<Response> {
	const m = I18N_PATH_RE.exec(path);
	const c = m ? await catalog(m[1]) : null;
	return c
		? new Response(JSON.stringify(c), {
				headers: {
					"content-type": "application/json; charset=utf-8",
					"cache-control": "no-cache",
				},
			})
		: notFound();
}

/**
 * The browser tab icon (`/favicon.ico`): `faviconUrl` is the asset path in the
 * source tree and the embedded copy inside a compiled binary (Bun's `file`
 * loader), so the same route serves both.
 */
export function faviconResponse(): Response {
	return new Response(Bun.file(faviconUrl), {
		headers: {
			"content-type": "image/x-icon",
			"cache-control": "no-cache",
		},
	});
}
