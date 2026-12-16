// Chatters dashboard widget — the active-chatters table + graph, laid out
// like the stats module: one row per channel with its current count, a total
// row, and the combined multi-series chart below. The chat-side hub (shared
// provider registry) publishes raw `chat.chatters` activity lists per channel
// (flushed within a second of each message); this widget counts the entries
// within its own `chatterWindow` config and folds them into a rolling history.

import { Badge, LineChart } from "@ui/components/";
import { t } from "@ui/i18n";
// biome-ignore lint/style/useImportType: <explanation>
import m from "mithril";
import {
	DEFAULT_CHATTER_SERIES_CAP,
	definitionSpecs,
	parseChannelSpec,
} from "../../../../../shared/channel_providers/config";
import {
	type ChartSample,
	mergeChartSeries,
} from "../../../../../shared/chart_series";
import type {
	ChannelWidgetModule,
	WidgetContext,
} from "../../../../../shared/contracts/frontend_module";
import type { ServerDashboardWidget } from "../../../../../shared/contracts/wire";
import {
	CHATTERS_CONFIG_FIELDS,
	chattersSeriesCapFromConfig,
	chatterWindowMinutesFromConfig,
} from "./config";
import "./styles.css";

/** Rolling history size per channel: one sample per minute. The widget's own
 * `seriesCap` config (a minutes-based history length) decides how many the
 * chart shows (like the stats module); this is the local retention floor,
 * grown to the largest cap seen so a configured history survives between
 * renders. */
let seriesCap = DEFAULT_CHATTER_SERIES_CAP;

/** Remember the largest history size any widget configures, so locally kept
 * samples never drop below what a chart asks for. */
function noteSeriesCap(w: ServerDashboardWidget): void {
	seriesCap = Math.max(seriesCap, chattersSeriesCapFromConfig(w.config));
}

/** Raw chatter activity per channel spec: `[username, lastMessageAt]` pairs
 * (newest first) as the registry tracks them. The window filter is applied at
 * render time, so every widget counts over its own configured window. */
const lists = new Map<string, [string, number][]>();

/** One timeline sample: a raw activity list captured at a whole minute
 * (epoch ms aligned to the minute boundary; oldest first in the history).
 * Sampling the raw list — not a count — keeps the history valid under any
 * widget's window, which recounts each sample at render time. */
type ListSample = { t: number; list: [string, number][] };

/** Rolling per-minute list history per channel spec (oldest first). */
const samples = new Map<string, ListSample[]>();

/** The current wall minute's boundary (epoch ms). */
function currentMinute(): number {
	return Math.floor(Date.now() / 60_000) * 60_000;
}

/** Replace one channel's activity list and record it in the per-minute
 * timeline: each wall minute holds one sample, refreshed in place as new
 * lists arrive, so the chart keeps a minute-resolution history that survives
 * page refreshes (re-seeded from the server's `widget.snapshot` history). */
function setList(spec: string, list: [string, number][]): void {
	lists.set(spec, list);
	const minute = currentMinute();
	const history = samples.get(spec) ?? [];
	const last = history[history.length - 1];
	if (last && last.t === minute)
		history[history.length - 1] = { t: minute, list };
	else {
		history.push({ t: minute, list });
		samples.set(spec, history.slice(-seriesCap));
	}
}

/** Count a channel's actives within `windowMinutes` (the widget's own
 * config), relative to `now` (a past sample recounts against its own time). */
function countWithin(
	list: [string, number][],
	windowMinutes: number,
	now = Date.now(),
): number {
	const cutoff = now - windowMinutes * 60_000;
	let n = 0;
	for (const [, ts] of list) if (ts >= cutoff) n++;
	return n;
}

/** The rolling chart history for one channel under a given window, limited
 * to the widget's own `seriesCap`: each per-minute sample is recounted
 * relative to its own capture time (the current minute's sample tracks
 * live). */
function chartPoints(
	spec: string,
	windowMinutes: number,
	cap = seriesCap,
): ChartSample[] {
	const now = Date.now();
	return (samples.get(spec) ?? []).slice(-cap).map(({ t, list }) => ({
		t,
		v: countWithin(list, windowMinutes, t < currentMinute() ? t : now),
	}));
}

function onFrame(event: string, data: unknown): void {
	if (event === "widget.snapshot") {
		// Warm start: the registry ships its raw activity lists (max window)
		// plus the per-minute history samples, so a refreshed dashboard picks
		// its chart back up instead of starting empty. Local samples newer
		// than the server's history are kept on top.
		const snapshot = data as {
			chatters?: Record<
				string,
				{ list?: [string, number][]; history?: ListSample[] }
			>;
		};
		for (const [spec, entry] of Object.entries(snapshot.chatters ?? {})) {
			const list = entry?.list ?? [];
			const serverHistory = [...(entry?.history ?? [])].sort(
				(a, b) => a.t - b.t,
			);
			const lastServerT = serverHistory.length
				? serverHistory[serverHistory.length - 1].t
				: 0;
			const local = (samples.get(spec) ?? []).filter((s) => s.t > lastServerT);
			samples.set(spec, [...serverHistory, ...local].slice(-seriesCap));
			lists.set(spec, list);
		}
	} else if (event === "chat.chatters") {
		const frame = data as { channel?: string; list?: [string, number][] };
		if (!frame.channel || !Array.isArray(frame.list)) return;
		setList(frame.channel, frame.list);
	}
}

/** The project's channel definitions as hub specs (the channels the widget
 * lists one row for). */
function configuredSpecs(ctx: WidgetContext): string[] {
	return definitionSpecs(ctx.channels);
}

/** The widget's own active window (minutes) — the count filter. */
function ownWindow(w: ServerDashboardWidget): number {
	return chatterWindowMinutesFromConfig(w.config);
}

/** The widget's own chart history length in minutes — one per-minute
 * sample per minute, so numerically also the sample count to keep. */
function ownSeriesCap(w: ServerDashboardWidget): number {
	return chattersSeriesCapFromConfig(w.config);
}

function badge(w: ServerDashboardWidget, ctx: WidgetContext): m.Vnode {
	const specs = configuredSpecs(ctx);
	if (specs.length === 0)
		return <Badge text={t("dash.widget_not_configured")} kind="warn" />;
	const window = ownWindow(w);
	const known = specs.filter((spec) => lists.has(spec));
	if (known.length === 0)
		return <Badge text={t("dash.widget_waiting")} kind="warn" />;
	const total = known.reduce(
		(sum, spec) => sum + countWithin(lists.get(spec) ?? [], window),
		0,
	);
	return <Badge text={total.toLocaleString()} kind="on" />;
}

function body(w: ServerDashboardWidget, ctx: WidgetContext): m.Children {
	const specs = configuredSpecs(ctx);
	if (specs.length === 0)
		return <p class="muted">{t("dash.widget_not_configured")}</p>;
	const window = ownWindow(w);
	// Grow the local retention to this widget's cap before reading samples,
	// so a freshly raised `seriesCap` keeps what the server warm-started.
	noteSeriesCap(w);

	// The chart keys by channel spec (one row per project channel); the
	// platform drives the brand-coloured `lc-line-{platform}` table hooks.
	const rows = specs.map((spec) => ({
		spec,
		parsed: parseChannelSpec(spec),
		count: lists.has(spec) ? countWithin(lists.get(spec) ?? [], window) : null,
	}));
	const known = rows.filter((row) => row.count !== null);
	const total = known.length
		? known.reduce((sum, row) => sum + (row.count ?? 0), 0)
		: null;

	const lines = mergeChartSeries(
		rows.flatMap(({ spec, parsed }) =>
			parsed
				? [
						{
							key: spec,
							label: `${parsed.platform}: ${spec.slice(parsed.platform.length + 1)}`,
							points: chartPoints(spec, window, ownSeriesCap(w)),
						},
					]
				: [],
		),
		t("chatters.total"),
	);

	return (
		<div class="chatters">
			<div class="chatters-table">
				{rows.map(({ spec, parsed, count }) =>
					parsed ? (
						<div
							class={`chatters-row chatters-row-${parsed.platform}`}
							key={spec}
						>
							<span class="chatters-row-label">
								{t(`chatters.${parsed.platform}`, {
									defaultValue: parsed.platform,
								})}
							</span>
							<span class="chatters-row-channel" title={parsed.channel}>
								{parsed.channel}
							</span>
							<span class="chatters-row-value">
								{count === null ? "—" : count.toLocaleString()}
							</span>
						</div>
					) : (
						<span key={spec} />
					),
				)}
				<div class="chatters-row chatters-row-total">
					<span class="chatters-row-label">{t("chatters.total")}</span>
					<span class="chatters-row-channel" />
					<span class="chatters-row-value">
						{total === null ? "—" : total.toLocaleString()}
					</span>
				</div>
			</div>
			<div class="chatters-spark">
				{lines.some((line) => line.points.length >= 2) ? (
					<LineChart series={lines} title={t("chatters.chart")} />
				) : (
					<span class="muted">{t("chatters.waiting")}</span>
				)}
			</div>
		</div>
	);
}

const chattersModule: ChannelWidgetModule<ServerDashboardWidget> = {
	id: "chatters",
	kind: "widget",
	widgetTypes: ["chatters"],
	defaultSize: { w: 4, h: 3 },
	minSize: { w: 1, h: 1 },
	configFields: CHATTERS_CONFIG_FIELDS,
	body,
	badge,
	onFrame,
};

export default chattersModule;
