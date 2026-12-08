/*
 * The statistics page's routes: the page HTML route and the read API.
 * `GET /api/statistics` takes `channels` (comma-separated provider specs),
 * `from`/`to` (epoch ms or ISO 8601) and optional `bucketMs` overrides, and
 * returns the repository-derived payload; asking for channels also starts
 * recording them.
 */
import { Elysia } from "elysia";
import { authenticatedHandler } from "../../../core/auth/authenticated";
import type { PageServices } from "../../../core/contracts";
import type { StatisticsStore } from "./store";

const MAX_CHANNELS = 20;

function parseTime(value: string | null): number | null {
	if (value === null || value.trim() === "") return null;
	const asNumber = Number(value);
	if (Number.isFinite(asNumber)) return Math.floor(asNumber);
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : null;
}

export function mountStatisticsRoutes(
	routes: Elysia,
	s: PageServices,
	store: StatisticsStore,
): void {
	const { auth, frontend } = s;
	routes
		.get(
			"/statistics/",
			authenticatedHandler(auth, () => frontend.htmlResponse("statistics")),
		)
		.get(
			"/api/statistics",
			authenticatedHandler(auth, (request) => {
				const url = new URL(request.url);
				const channels = [
					...new Set(
						(url.searchParams.get("channels") ?? "")
							.split(",")
							.map((spec) => spec.trim())
							.filter(Boolean),
					),
				];
				if (!channels.length)
					return Response.json(
						{ ok: false, error: "channels are required", code: 400 },
						{ status: 400 },
					);
				if (channels.length > MAX_CHANNELS)
					return Response.json(
						{
							ok: false,
							error: `at most ${MAX_CHANNELS} channels`,
							code: 400,
						},
						{ status: 400 },
					);
				const to = parseTime(url.searchParams.get("to")) ?? Date.now();
				const from =
					parseTime(url.searchParams.get("from")) ?? to - 60 * 60 * 1000;
				if (from >= to)
					return Response.json(
						{ ok: false, error: "from must be before to", code: 400 },
						{ status: 400 },
					);
				// Tracking the requested channels is what starts their
				// recording (viewer poll + chat attach), so the page needs no
				// separate setup call.
				store.track(channels);
				return Response.json(store.payload(channels, { from, to }));
			}),
		);
}
