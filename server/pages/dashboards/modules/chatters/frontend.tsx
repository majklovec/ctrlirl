// Chatters dashboard widget — the active-chatters table + graph, laid out
// like the stats module: one row per channel with its current count, a total
// row, and the combined multi-series chart below. The chat-side hub (shared
// provider registry) publishes raw `chat.chatters` activity lists per channel
// (flushed within a second of each message); this widget counts the entries
// within its own `chatterWindow` config and folds them into a rolling history.

import { Badge, LineChart } from "@ui/components/";
import { t } from "@ui/i18n";
import m from "mithril";
import {
	mergeChartSeries,
	type ChartSample,
} from "../../../../../shared/chart_series";
import type {
	ChannelWidgetModule,
	WidgetContext,
} from "../../../../../shared/contracts/frontend_module";
import type { ServerDashboardWidget } from "../../../../../shared/contracts/wire";
import { parseChannelSpec } from "../../../../../shared/channel_providers/config";
import {
	chatterWindowMinutesFromConfig,
	CHATTERS_CONFIG_FIELDS,
	chattersSpecsFromConfig,
} from "./config";
import "./styles.css";

/** Rolling history size per channel (samples arrive within ~1 s of messages,
 * so this covers a few hours of chat). */
const SERIES_CAP = 240;

/** Raw chatter activity per channel spec: `[username, lastMessageAt]` pairs
 * (newest first) as the registry tracks them. The window filter is applied at
 * render time, so every widget counts over its own configured window. */
const lists = new Map<string, [string, number][]>();

/** One timeline sample: a received activity list plus the wall-clock time it
 * arrived (oldest first). Sampling the raw list — not a count — keeps the
 * history valid under any widget's window. */
type ListSample = { t: number; list: [string, number][] };

/** Rolling list history per channel spec (oldest first). */
const samples = new Map<string, ListSample[]>();

/** Replace one channel's activity list and advance its timeline (the graph
 * samples on every frame, like the stats module), so a steady count still
 * draws. */
function setList(spec: string, list: [string, number][]): void {
	lists.set(spec, list);
	const history = samples.get(spec) ?? [];
	history.push({ t: Date.now(), list });
	samples.set(spec, history.slice(-SERIES_CAP));
}

/** Count a channel's actives within `windowMinutes` (the widget's own config). */
function countWithin(list: [string, number][], windowMinutes: number): number {
	const cutoff = Date.now() - windowMinutes * 60_000;
	let n = 0;
	for (const [, ts] of list) if (ts >= cutoff) n++;
	return n;
}

/** The rolling chart history for one channel under a given window. */
function chartPoints(
	spec: string,
	windowMinutes: number,
): ChartSample[] {
	return (samples.get(spec) ?? []).map(({ t, list }) => ({
		t,
		v: countWithin(list, windowMinutes),
	}));
}

function onFrame(event: string, data: unknown): void {
	if (event === "widget.snapshot") {
		// Warm start: the registry ships its raw activity lists (max window),
		// so a refreshed dashboard picks up where it left off.
		const snapshot = data as {
			chatters?: Record<string, { list?: [string, number][] }>;
		};
		for (const [spec, entry] of Object.entries(snapshot.chatters ?? {}))
			setList(spec, entry?.list ?? []);
	} else if (event === "chat.chatters") {
		const frame = data as { channel?: string; list?: [string, number][] };
		if (!frame.channel || !Array.isArray(frame.list)) return;
		setList(frame.channel, frame.list);
	}
}

function configuredSpecs(w: ServerDashboardWidget): string[] {
	return chattersSpecsFromConfig(w.config).filter(
		(spec): spec is string => spec !== null,
	);
}

/** The widget's own active window (minutes) — the count filter. */
function ownWindow(w: ServerDashboardWidget): number {
	return chatterWindowMinutesFromConfig(w.config);
}

function badge(w: ServerDashboardWidget, _ctx: WidgetContext): m.Vnode {
	const specs = configuredSpecs(w);
	if (specs.length === 0)
		return <Badge text={t("dash.widget_not_configured")} kind="warn" />;
	const window = ownWindow(w);
	const known = specs.filter((spec) => lists.has(spec));
	if (known.length === 0) return <Badge text={t("dash.widget_waiting")} kind="warn" />;
	const total = known.reduce(
		(sum, spec) => sum + countWithin(lists.get(spec) ?? [], window),
		0,
	);
	return <Badge text={total.toLocaleString()} kind="on" />;
}

function body(w: ServerDashboardWidget, _ctx: WidgetContext): m.Children {
	const specs = configuredSpecs(w);
	if (specs.length === 0)
		return <p class="muted">{t("dash.widget_not_configured")}</p>;
	const window = ownWindow(w);

	// One config slot per platform, so the platform doubles as the chart key
	// and drives the brand-coloured `lc-line-{platform}` hooks.
	const rows = specs.map((spec) => ({
		spec,
		parsed: parseChannelSpec(spec),
		count: lists.has(spec)
			? countWithin(lists.get(spec) ?? [], window)
			: null,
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
							key: parsed.platform,
							label: t(`chatters.${parsed.platform}`, {
								defaultValue: parsed.platform,
							}),
							points: chartPoints(spec, window),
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
						<div class={`chatters-row chatters-row-${parsed.platform}`} key={spec}>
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
	configFields: CHATTERS_CONFIG_FIELDS,
	body,
	badge,
	onFrame,
};

export default chattersModule;