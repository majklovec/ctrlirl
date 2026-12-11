/*
 * The statistics page: persisted viewer / chatter / message-rate charts,
 * a per-stream summary table and the user → channel Sankey, all fed by
 * GET /api/statistics (the repository-derived payload). Channels are
 * provider specs (`<platform>:<channel>`) kept in localStorage; the range
 * is a preset picker. Refetching happens on channel/range change and via
 * the refresh button (no live push in v1).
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
import {
	CHANNEL_PLATFORMS,
	type ChannelPlatform,
	channelSpecFor,
} from "../../../../shared/channel_providers/config";
import { mergeChartSeries } from "../../../../shared/chart_series";
import { ServerNav } from "../../../shell/nav";
import { StreamingCalendar } from "./streaming_calendar";
import "./statistics.css";

interface ChannelRef {
	platform: ChannelPlatform;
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
interface SankeyData {
	nodes: { id: string; name: string }[];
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

const STORAGE_KEY = "statistics.channels";
const RANGES = [
	{ key: "15m", label: "last 15 min", ms: 15 * 60 * 1000 },
	{ key: "1h", label: "last 1 h", ms: 60 * 60 * 1000 },
	{ key: "6h", label: "last 6 h", ms: 6 * 60 * 60 * 1000 },
	{ key: "24h", label: "last 24 h", ms: 24 * 60 * 60 * 1000 },
] as const;

const state = {
	channels: loadChannels(),
	/** Spec of the channel the add form is filling in. */
	draftPlatform: "twitch" as ChannelPlatform,
	draftChannel: "",
	rangeKey: "1h" as (typeof RANGES)[number]["key"],
	includeTotal: true,
	payload: null as StatisticsPayload | null,
	loading: false,
	error: null as string | null,
};

function loadChannels(): ChannelRef[] {
	try {
		const raw = localStorage.getItem(STORAGE_KEY);
		if (!raw) return [];
		const parsed = JSON.parse(raw) as ChannelRef[];
		return Array.isArray(parsed)
			? parsed.filter(
					(c) =>
						c &&
						typeof c.channel === "string" &&
						(CHANNEL_PLATFORMS as readonly string[]).includes(c.platform),
				)
			: [];
	} catch {
		return [];
	}
}

function saveChannels(): void {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify(state.channels));
	} catch {
		// Storage full/blocked — the page still works for this session.
	}
}

const specs = (): string[] => [
	...new Set(
		state.channels
			.map((c) => channelSpecFor(c.platform, c.channel))
			.filter((spec): spec is string => spec !== null),
	),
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
			channels: list.join(","),
			from: String(to - range.ms),
			to: String(to),
		});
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

function addChannel(): void {
	const spec = channelSpecFor(state.draftPlatform, state.draftChannel);
	if (!spec || specs().includes(spec)) return;
	state.channels = [
		...state.channels,
		{ platform: state.draftPlatform, channel: state.draftChannel.trim() },
	];
	state.draftChannel = "";
	saveChannels();
	void refresh();
}

function removeChannel(ref: ChannelRef): void {
	const spec = channelSpecFor(ref.platform, ref.channel);
	state.channels = state.channels.filter(
		(c) => channelSpecFor(c.platform, c.channel) !== spec,
	);
	saveChannels();
	void refresh();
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
	hint = "No data for the selected range yet.",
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

function channelControls(): m.Children {
	return (
		<div class="stat-controls">
			<div class="stat-channel-list">
				{state.channels.length === 0 ? (
					<span class="muted">No channels yet — add one below.</span>
				) : (
					state.channels.map((ref) => {
						const spec =
							channelSpecFor(ref.platform, ref.channel) ?? ref.channel;
						return (
							<span class="stat-chip" key={spec}>
								<span class="stat-chip-platform">{ref.platform}</span>
								{ref.channel}
								<button
									type="button"
									class="stat-chip-remove"
									aria-label={`Remove ${spec}`}
									onClick={() => removeChannel(ref)}
								>
									×
								</button>
							</span>
						);
					})
				)}
			</div>
			<form
				class="stat-add"
				onsubmit={(e: SubmitEvent) => {
					e.preventDefault();
					addChannel();
				}}
			>
				<select
					aria-label="Platform"
					value={state.draftPlatform}
					onchange={(e: Event) => {
						state.draftPlatform = (e.currentTarget as HTMLSelectElement)
							.value as ChannelPlatform;
					}}
				>
					{CHANNEL_PLATFORMS.map((platform) => (
						<option key={platform} value={platform}>
							{platform}
						</option>
					))}
				</select>
				<input
					type="text"
					placeholder="channel name"
					aria-label="Channel name"
					value={state.draftChannel}
					oninput={(e: Event) => {
						state.draftChannel = (e.currentTarget as HTMLInputElement).value;
					}}
				/>
				<Button label="Add channel" onclick={() => addChannel()} />
			</form>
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
					{range.label}
				</button>
			))}
			<Button label="Refresh" onclick={() => void refresh()} />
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

function summaryTable(): m.Children {
	const summary = state.payload?.summary ?? [];
	if (!summary.length) return <p class="muted">Nothing recorded yet.</p>;
	return (
		<table class="stat-summary">
			<thead>
				<tr>
					<th>Channel</th>
					<th>Messages</th>
					<th>Chatters</th>
					<th>Peak viewers</th>
					<th>Latest stream</th>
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

const statisticsPage: m.Component = {
	oncreate() {
		void refresh();
	},
	view: () => (
		<Page nav={<ServerNav active="statistics" />} title={t("statistics.title")}>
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
					total series
				</label>
			</Card>
			{state.error ? <p class="stat-error">{state.error}</p> : null}
			{specs().length === 0 ? (
				<EmptyState message="Add at least one channel to see statistics." />
			) : state.loading ? (
				<p class="muted">Loading…</p>
			) : (
				<>
					{state.payload ? statCards() : null}
					<StreamingCalendar specs={specs()} />
					<div class="stat-grid">
						{chartCard(
							"Viewers",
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
							"Active chatters",
							toSeries(
								state.payload?.chatters ?? [],
								(p) => p.bucket,
								(p) => p.chatters,
							),
							"No chat recorded for the selected range yet.",
						)}
						{chartCard(
							"Messages",
							toSeries(
								state.payload?.messageRate ?? [],
								(p) => p.bucket,
								(p) => p.msgs,
							),
							"No chat recorded for the selected range yet.",
						)}
						<Card title="Per-stream summary">{summaryTable()}</Card>
						<Card title="Top users by channel" class="stat-sankey-card">
							{state.payload && state.payload.sankey.links.length ? (
								<div class="stat-sankey">
									<SanChart
										nodes={state.payload.sankey.nodes}
										links={state.payload.sankey.links}
										title="Users by channel"
									/>
								</div>
							) : (
								<p class="muted">
									No chat recorded for the selected range yet.
								</p>
							)}
						</Card>
					</div>
				</>
			)}
		</Page>
	),
};

void mountPage(() => t("statistics.title"), statisticsPage);
