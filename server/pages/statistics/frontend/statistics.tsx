/*
 * The statistics page: persisted viewer / chatter / message-rate charts,
 * a per-stream summary table and the user → channel Sankey, all fed by
 * GET /api/statistics (the repository-derived payload). Channels are the
 * active project's global channel definitions (pushed over the shared live
 * feed), kept read-only here — they are managed on the Projects page; the
 * range is a preset picker. Refetching happens on project/range change and
 * via the refresh button (no live push in v1).
 */

import { apiErrorMessage, apiJson } from "@ui/api_client";
import {
	Button,
	Card,
	type ChartSeries,
	EmptyState,
	LineChart,
	Page,
	SanChart,
} from "@ui/components/";
import { t } from "@ui/i18n";
import { mountPage } from "@ui/util";
// biome-ignore lint/style/useImportType: used in JSX
import m from "mithril";
import { mergeChartSeries } from "../../../../shared/chart_series";
import { serverLive } from "../../../shell/live";
import { ServerNav } from "../../../shell/nav";
import {
	getActiveProjectId,
	onProjectChanged,
} from "../../../shell/project_select";
import { StreamingCalendar } from "./streaming_calendar";
import "./statistics.css";

interface ChannelRef {
	platform: string;
	channel: string;
}

interface ViewerPoint {
	channelId: string;
	ts: number;
	count: number;
}
interface ChatterPoint {
	channelId: string;
	bucket: number;
	chatters: number;
}
interface MessageRatePoint {
	channelId: string;
	bucket: number;
	msgs: number;
}
interface SummaryRow {
	channelId: string;
	streamId: number | null;
	messages: number;
	chatters: number;
	peakViewers: number;
}
interface SankeyNode {
	id: string;
	name: string;
}
interface SankeyData {
	nodes: SankeyNode[];
	links: { source: string; target: string; value: number }[];
}
interface StatCards {
	currentViewers: number;
	totalMessages: number;
	activeChatters: number;
	streamHours: number;
}
interface StatisticsPayload {
	cards: StatCards;
	viewers: ViewerPoint[];
	chatters: ChatterPoint[];
	messageRate: MessageRatePoint[];
	summary: SummaryRow[];
	sankey: SankeyData;
}

const RANGES = [
	{ key: "15m", labelKey: "statistics.range_15m", ms: 15 * 60 * 1000 },
	{ key: "1h", labelKey: "statistics.range_1h", ms: 60 * 60 * 1000 },
	{ key: "6h", labelKey: "statistics.range_6h", ms: 6 * 60 * 60 * 1000 },
	{ key: "24h", labelKey: "statistics.range_24h", ms: 24 * 60 * 60 * 1000 },
] as const;

const state = {
	rangeKey: "1h" as (typeof RANGES)[number]["key"],
	includeTotal: true,
	payload: null as StatisticsPayload | null,
	loading: false,
	error: null as string | null,
};

/** The active project's channel definitions (the shared live feed pushes
 * them per selected project; empty until one arrives). */
function channels(): ChannelRef[] {
	return [...serverLive.projectChannels];
}

/** The channel definitions as provider specs (`<platform>:<channel>`). The
 * API derives the same set from the `?project=` it scopes to. */
const specs = (): string[] => [
	...new Set(channels().map((c) => `${c.platform}:${c.channel}`)),
];

async function refresh(): Promise<void> {
	const list = specs();
	if (!list.length) {
		state.payload = null;
		state.error = null;
		return;
	}
	state.loading = true;
	state.error = null;
	try {
		const range = RANGES.find((r) => r.key === state.rangeKey)!;
		const to = Date.now();
		const query = new URLSearchParams({
			from: String(to - range.ms),
			to: String(to),
		});
		const project = getActiveProjectId();
		if (project) query.set("project", project);
		state.payload = await apiJson<StatisticsPayload>(
			`/api/statistics?${query}`,
		);
	} catch (err) {
		state.error = apiErrorMessage(err);
		state.payload = null;
	} finally {
		state.loading = false;
		// The fetch resolves outside mithril's event cycle — schedule the
		// redraw the state change deserves.
		void m.redraw();
	}
}

/** Per-channel line series from a `(channelId, ts, value)` triple list. */
function toSeries<T extends { channelId: string }>(
	points: readonly T[],
	time: (point: T) => number,
	value: (point: T) => number,
): ChartSeries[] {
	const byChannel = new Map<string, { t: number; v: number }[]>();
	for (const point of points) {
		let series = byChannel.get(point.channelId);
		if (!series) {
			series = [];
			byChannel.set(point.channelId, series);
		}
		series.push({ t: time(point), v: value(point) });
	}
	return [...byChannel].map(([channelId, chartPoints]) => ({
		key: channelId.replaceAll(/[^a-z0-9]+/gi, "-"),
		label: channelId,
		points: chartPoints.sort((a, b) => a.t - b.t),
	}));
}

/** A chart card; falls back to a muted hint when nothing plottable exists. */
function chartCard(
	title: string,
	series: ChartSeries[],
	hint = t("statistics.no_data_range"),
): m.Children {
	return (
		<Card title={title} class="stat-chart-card">
			{series.some((line) => line.points.length >= 2) ? (
				<div class="stat-chart">
					<LineChart series={series} title={title} />
				</div>
			) : (
				<p class="muted">{hint}</p>
			)}
		</Card>
	);
}

/** The project's channel definitions as read-only chips — channels are
 * managed on the Projects page, not here. */
function channelControls(): m.Children {
	const list = channels();
	return (
		<div class="stat-controls">
			<div class="stat-channel-list">
				{list.length === 0 ? (
					<span class="muted">{t("statistics.no_channels_hint")}</span>
				) : (
					list.map((ref) => {
						const spec = `${ref.platform}:${ref.channel}`;
						return (
							<span class="stat-chip" key={spec}>
								<span class="stat-chip-platform">{ref.platform}</span>
								{ref.channel}
							</span>
						);
					})
				)}
			</div>
		</div>
	);
}

function rangeControls(): m.Children {
	return (
		<div class="stat-range">
			{RANGES.map((range) => (
				<button
					type="button"
					key={range.key}
					class={
						state.rangeKey === range.key
							? "stat-range-btn active"
							: "stat-range-btn"
					}
					onClick={() => {
						state.rangeKey = range.key;
						void refresh();
					}}
				>
					{t(range.labelKey)}
				</button>
			))}
			<Button label={t("statistics.refresh")} onclick={() => void refresh()} />
		</div>
	);
}

/** The four headline numbers of the selected range. */
function statCards(): m.Children {
	const cards = state.payload?.cards;
	const values: Array<[string, number | undefined]> = [
		[t("statistics.cards_viewers"), cards?.currentViewers],
		[t("statistics.cards_messages"), cards?.totalMessages],
		[t("statistics.cards_chatters"), cards?.activeChatters],
		[t("statistics.cards_hours"), cards?.streamHours],
	];
	return (
		<div class="stat-cards">
			{values.map(([label, value]) => (
				<div class="stat-card" key={label}>
					<span class="stat-card-value">
						{value === undefined ? "–" : value.toLocaleString()}
					</span>
					<span class="stat-card-label">{label}</span>
				</div>
			))}
		</div>
	);
}

/** The Sankey's target nodes are channel-days (`day:<channel>:<YYYY-MM-DD>`,
 * server local time); their graph label becomes `<channel> <localized date>`
 * so each ribbon segment reads as its stream-day inside the diagram. */
function sankeyLabelledNodes(): SankeyNode[] {
	const nodes = state.payload?.sankey.nodes ?? [];
	const cache = new Map<string, string>();
	return nodes.map((node) => {
		if (!node.id.startsWith("day:")) return node;
		// `day:<channelId>:<YYYY-MM-DD>` — channel ids may themselves contain
		// ":" (e.g. `twitch:alice`), so the day is the last segment.
		const cut = node.id.lastIndexOf(":");
		if (cut <= "day:".length) return node;
		const channelId = node.id.slice("day:".length, cut);
		const dayKey = node.id.slice(cut + 1);
		const cached = cache.get(node.id);
		if (cached !== undefined) return { ...node, name: cached };
		const [year, month, day] = dayKey.split("-").map(Number);
		const label = Number.isInteger(year)
			? new Date(year, month - 1, day).toLocaleDateString(undefined, {
					month: "2-digit",
					day: "2-digit",
				})
			: dayKey;
		const name = `${channelId} ${label}`;
		cache.set(node.id, name);
		return { ...node, name };
	});
}

function summaryTable(): m.Children {
	const summary = state.payload?.summary ?? [];
	if (!summary.length)
		return <p class="muted">{t("statistics.nothing_recorded")}</p>;
	return (
		<table class="stat-summary">
			<thead>
				<tr>
					<th>{t("statistics.table_channel")}</th>
					<th>{t("statistics.table_messages")}</th>
					<th>{t("statistics.table_chatters")}</th>
					<th>{t("statistics.table_peak")}</th>
					<th>{t("statistics.table_latest")}</th>
				</tr>
			</thead>
			<tbody>
				{summary.map((row) => (
					<tr key={row.channelId}>
						<td>{row.channelId}</td>
						<td>{row.messages.toLocaleString()}</td>
						<td>{row.chatters.toLocaleString()}</td>
						<td>{row.peakViewers.toLocaleString()}</td>
						<td>{row.streamId === null ? "—" : `#${row.streamId}`}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

let offFeed: (() => void) | null = null;
let offProjectChanged: (() => void) | null = null;

const statisticsPage: m.Component = {
	oncreate() {
		// The channels come from the shared live feed's `project.channels`
		// push — refetch the records whenever the active project's channel
		// definitions change (the socket reconnects per project).
		offFeed = serverLive.on({ channels: () => void refresh() });
		// The project selector switched project: rescope the records (the
		// calendar refetches itself via its changed specs attr).
		offProjectChanged = onProjectChanged(() => {
			void refresh();
		});
		void refresh();
	},
	onremove() {
		offFeed?.();
		offFeed = null;
		offProjectChanged?.();
		offProjectChanged = null;
	},
	view: () => (
		<Page nav={<ServerNav active="statistics" />}>
			<Card title={t("statistics.title")} class="stat-controls-card">
				{channelControls()}
				{rangeControls()}
				<label class="stat-total-toggle">
					<input
						type="checkbox"
						checked={state.includeTotal}
						onchange={(e: Event) => {
							state.includeTotal = (
								e.currentTarget as HTMLInputElement
							).checked;
						}}
					/>
					{t("statistics.total_series")}
				</label>
			</Card>
			{state.error ? <p class="stat-error">{state.error}</p> : null}
			{specs().length === 0 ? (
				<EmptyState message={t("statistics.no_channels_empty")} />
			) : state.loading ? (
				<p class="muted">{t("statistics.loading")}</p>
			) : (
				<>
					{state.payload ? statCards() : null}
					<StreamingCalendar specs={specs()} />
					<div class="stat-grid">
						{chartCard(
							t("statistics.chart_viewers"),
							mergeChartSeries(
								toSeries(
									state.payload?.viewers ?? [],
									(p) => p.ts,
									(p) => p.count,
								),
								"total",
								state.includeTotal,
							),
						)}
						{chartCard(
							t("statistics.chart_chatters"),
							toSeries(
								state.payload?.chatters ?? [],
								(p) => p.bucket,
								(p) => p.chatters,
							),
							t("statistics.no_chat_range"),
						)}
						{chartCard(
							t("statistics.chart_messages"),
							toSeries(
								state.payload?.messageRate ?? [],
								(p) => p.bucket,
								(p) => p.msgs,
							),
							t("statistics.no_chat_range"),
						)}
						<Card title={t("statistics.summary_title")}>{summaryTable()}</Card>
						<Card title={t("statistics.sankey_title")} class="stat-sankey-card">
							{state.payload?.sankey.links.length ? (
								<div class="stat-sankey">
									{(() => {
										const labelled = sankeyLabelledNodes();
										return (
											<SanChart
												nodes={labelled}
												links={state.payload.sankey.links}
												// Column per stream-day: the marker bars along
												// the top, newest stream-day first.
												markers={labelled
													.filter((node) => node.id.startsWith("day:"))
													.map((node) => node.id)}
												title={t("statistics.sankey_chart")}
											/>
										);
									})()}
								</div>
							) : (
								<p class="muted">{t("statistics.no_chat_range")}</p>
							)}
						</Card>
					</div>
				</>
			)}
		</Page>
	),
};

void mountPage(() => t("statistics.title"), statisticsPage);
