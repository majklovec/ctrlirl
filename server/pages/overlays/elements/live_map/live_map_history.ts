import type { ElementContext } from "@ui/overlay/element";
import type { LiveMapProps } from "./live_map_props";

interface HistoryLayer {
	clearLayers(): void;
}

declare const L: {
	polyline(
		points: [number, number][],
		style: Record<string, string | number | boolean>,
	): { addTo(layer: HistoryLayer): void };
};

const HISTORY_POLL_MS = 5000;

interface MapHistoryPath {
	id: string;
	name: string;
	startedAt: number;
	endedAt: number | null;
	points: { lat: number; lon: number; at: number }[];
}

export interface LiveMapHistoryState {
	historyLayer: HistoryLayer;
	historyTimer: 0 | ReturnType<typeof setInterval>;
	ctx: ElementContext;
	lastProps: LiveMapProps;
}

/** The owner-token endpoint is shared by the runtime page and editor. */
function mapHistoryUrl(ctx: ElementContext): string | null {
	if (!ctx.overlayId || !ctx.token) return null;
	return (
		"/overlay/" +
		encodeURIComponent(ctx.overlayId) +
		"/map-history?token=" +
		encodeURIComponent(ctx.token)
	);
}

/** Draw the active route below markers; archived segments stay server-side. */
function drawHistory(
	state: LiveMapHistoryState,
	paths: MapHistoryPath[],
): void {
	const layer = state.historyLayer;
	layer.clearLayers();
	const path = paths.find((p) => p.name === "default" && p.endedAt === null);
	if (!path || path.points.length < 2) return;
	const latLngs = path.points.map(
		(point) => [point.lat, point.lon] as [number, number],
	);
	const color = state.lastProps.historyColor;
	L.polyline(latLngs, {
		color: "#fff",
		weight: 7,
		opacity: 0.9,
		interactive: false,
		lineJoin: "round",
		lineCap: "butt",
	}).addTo(layer);
	L.polyline(latLngs, {
		color,
		weight: 4,
		opacity: 1,
		interactive: false,
		lineJoin: "round",
		lineCap: "round",
		title: "Route: default",
	}).addTo(layer);
}

/** Fetch and redraw the route; failed polls are retried by the next timer tick. */
export async function fetchHistory(
	state: LiveMapHistoryState,
): Promise<boolean> {
	const url = mapHistoryUrl(state.ctx);
	if (!url) return false;
	try {
		const res = await fetch(url);
		if (!res.ok) return false;
		const body = (await res.json()) as { paths?: MapHistoryPath[] };
		drawHistory(state, Array.isArray(body.paths) ? body.paths : []);
		return true;
	} catch {
		return false;
	}
}

function startHistoryTimer(state: LiveMapHistoryState): void {
	if (state.historyTimer) return;
	state.historyTimer = setInterval(() => {
		void fetchHistory(state);
	}, HISTORY_POLL_MS);
	state.historyTimer.unref?.();
	void fetchHistory(state);
}

export function stopHistoryTimer(state: LiveMapHistoryState): void {
	if (!state.historyTimer) return;
	clearInterval(state.historyTimer);
	state.historyTimer = 0;
	state.historyLayer.clearLayers();
}

/** Start, stop, or refresh history when its props change. */
export function syncHistory(
	state: LiveMapHistoryState,
	props: LiveMapProps,
	previous: LiveMapProps,
): void {
	if (props.keepHistory) {
		if (!state.historyTimer) startHistoryTimer(state);
		else if (previous.historyColor !== props.historyColor)
			void fetchHistory(state);
	} else if (state.historyTimer) {
		stopHistoryTimer(state);
	}
}
