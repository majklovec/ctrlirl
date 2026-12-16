/* Network card: interface detection, the SRTLA bond-selection column (only
 * while the srtla module is active on the device — the bond feeds its source
 * routing), and the live SRTLA link stats matched to interfaces by source IP
 * (shown on the role that pushes the SRTLA leg's stats — `stream.stats` on
 * the encoder; the link columns sit muted until/unless stats arrive).
 */
import "./styles.css";
import type {
	CtrlinkStreamerRuntimeStatus,
	CtrlinkStreamerTunnelStatus,
} from "@shared/contracts/ctrlink_streamer";
import type {
	DeviceDashboardWidget,
	FrontendModule,
} from "@shared/contracts/frontend_module";
import type { CtrlinkDiscoveredRelay } from "@shared/contracts/module_capabilities";
import { isCtrlinkTun } from "@shared/ctrlink_discovery";
import { roleServes, roleServesOrLegacy } from "@shared/ui/role_view";
import { Badge, Card, type Child, Sparkline } from "@ui/components/";
import { card, type DeviceCard } from "@ui/device/store";
import { t } from "@ui/i18n";
import { formatBitrate, formatSpeed, since } from "@ui/util";
import { moduleIcon } from "@ui/module_icon";
// biome-ignore lint/style/useImportType: used in JSX
import m from "mithril";
import log from "./log";
import { defaultRouteRowIndex } from "./route_view";
import type { Iface, NetworkStatus, SrtlaLinkStats } from "./types";

const STATS_STALE_MS = 5_000;
const LINK_COLUMNS = 7;

/** The SRTLA leg's stats push name (the encoder role pushes `stream.stats`). */
const SRTLA_STATS_EVENTS = ["stream.stats"] as const;

/** The newest valid SRTLA stats push frame with its payload. */
function statsFrame(
	host: DeviceCard,
):
	| { at: number; data: { stats: { links?: SrtlaLinkStats[] } | null } }
	| undefined {
	let frame:
		| { at: number; data: { stats: { links?: SrtlaLinkStats[] } | null } }
		| undefined;
	for (const name of SRTLA_STATS_EVENTS) {
		const entry = host.st.events.get(name);
		if (!entry) continue;
		const data = entry.data as
			| { stats?: { links?: SrtlaLinkStats[] } | null }
			| undefined;
		if (!data || (data.stats && !Array.isArray(data.stats.links))) continue;
		if (!frame || entry.at > frame.at)
			frame = { at: entry.at, data: { stats: data.stats ?? null } };
	}
	return frame;
}

/** The newest `network.traffic` push: the relay-role backend's 1 Hz
 * per-interface transfer-rate samples. */
interface TrafficFrame {
	at: number;
	rates: { iface: string; rxBytesPerSec: number; txBytesPerSec: number }[];
}

function trafficFrame(host: DeviceCard): TrafficFrame | undefined {
	const entry = host.st.events.get("network.traffic");
	if (!entry) return undefined;
	const data = entry.data as TrafficFrame | undefined;
	if (!data || !Array.isArray(data.rates)) return undefined;
	return data;
}

const SERIES_WINDOW = 60;
/** One sparkline sample: ms timestamp + the measured value. */
interface SeriesSample {
	t: number;
	v: number;
}
/** The sparkline fields tracked per interface: the live SRTLA link metrics
 * (keyed by the link source IP), the interface signal quality (keyed by
 * interface name, as it comes from the OS status, not the SRTLA push) and —
 * on the relay role — the interface's transfer rates (the `network.traffic`
 * push, also keyed by interface name). */
type SeriesKey = "bitrate" | "rtt" | "inflight" | "signal" | "rx" | "tx";
/** Per-connection trend history: series key → interface key → samples. */
const seriesHistory = new WeakMap<
	DeviceCard,
	Map<SeriesKey, Map<string, SeriesSample[]>>
>();

/** The recorded trend for one (series, interface) on one connection. */
const seriesOf = (
	host: DeviceCard,
	key: SeriesKey,
	ip: string,
): SeriesSample[] => seriesHistory.get(host)?.get(key)?.get(ip) ?? [];

/** Append one sample, trimming each series to the sparkline window. */
function pushSample(
	host: DeviceCard,
	key: SeriesKey,
	ip: string,
	v: number,
): void {
	let bySeries = seriesHistory.get(host);
	if (!bySeries) {
		bySeries = new Map();
		seriesHistory.set(host, bySeries);
	}
	let byIface = bySeries.get(key);
	if (!byIface) {
		byIface = new Map();
		bySeries.set(key, byIface);
	}
	let samples = byIface.get(ip);
	if (!samples) {
		samples = [];
		byIface.set(ip, samples);
	}
	samples.push({ t: Date.now(), v });
	if (samples.length > SERIES_WINDOW) samples.shift();
}

/** Signal-quality meter, its percentage, and a sparkline of recent readings
 * (cellular/modem interfaces only — wired ones have no signal quality). */
function signal(host: DeviceCard, iface: string, quality?: number): m.Vnode {
	if (quality === undefined) return <span class="muted">—</span>;
	return (
		<span class="spark-cell" title={t("dev.signal_title")}>
			<Sparkline
				points={seriesOf(host, "signal", iface)}
				title={t("dev.signal_title")}
			/>
			<span>
				<meter
					min={0}
					max={100}
					low={30}
					high={60}
					optimum={100}
					value={quality}
				/>
				{` ${quality}%`}
			</span>
		</span>
	);
}

function linkState(l: SrtlaLinkStats): m.Vnode {
	if (l.timed_out) return <Badge text={t("dev.link_timed_out")} kind="off" />;
	if (!l.connected)
		return <Badge text={t("dev.control_connecting")} kind="warn" />;
	if (l.stall_gated) return <Badge text={t("dev.link_stalled")} kind="warn" />;
	if (l.weak)
		return (
			<span title={l.weak_reason ?? ""}>
				<Badge text={t("dev.link_weak")} kind="warn" />
			</span>
		);
	return (
		<Badge
			text={l.sole_carrier ? t("dev.link_sole") : t("dev.link_up")}
			kind="on"
		/>
	);
}

/** The enhanced scheduler's score, compact: relative ranking is all that
 * matters, so one decimal is enough above 10. */
const formatScore = (score: number): string =>
	score >= 10 ? score.toFixed(1) : score.toFixed(3);

/** Score as a percentage of the best link's score in the same push — scores
 * are scaled, so only the ranking against the best link carries meaning. */
export function scoreShare(
	score: number | undefined,
	best: number,
): number | undefined {
	if (score === undefined || best <= 0) return undefined;
	return Math.round((score / best) * 100);
}

function linkCells(
	host: DeviceCard,
	l: SrtlaLinkStats | undefined,
	total: number,
	best: number,
): m.Vnode[] {
	const cell = (child: Child, cls = "", title?: string): m.Vnode => (
		<td class={`link-col ${cls}`.trim()} title={title}>
			{child}
		</td>
	);
	if (!l) return Array.from({ length: LINK_COLUMNS }, () => cell("—", "muted"));
	const share = total ? l.bitrate_bytes_per_sec / total : 0;
	const quality = scoreShare(l.score, best);
	return [
		cell(linkState(l), "", l.label ?? ""),
		cell(
			<span
				class="spark-cell"
				title={t("dev.link_share_title", {
					percentage: Math.round(share * 100),
					rtt: Math.round(l.rtt_min_ms),
				})}
			>
				<Sparkline
					points={seriesOf(host, "bitrate", l.ip)}
					title={t("dev.link_bitrate_title")}
				/>
				{formatBitrate(l.bitrate_bytes_per_sec)}
			</span>,
			"num",
		),
		cell(
			<span
				class="spark-cell"
				title={t("dev.link_min_rtt", { rtt: Math.round(l.rtt_min_ms) })}
			>
				<Sparkline
					points={seriesOf(host, "rtt", l.ip)}
					title={t("dev.link_rtt_title")}
				/>
				{l.connected ? `${Math.round(l.rtt_ms)} ms` : "—"}
			</span>,
			"num is-rtt",
		),
		cell(
			<span class="spark-cell" title={t("dev.th.in_flight_title")}>
				<Sparkline
					points={seriesOf(host, "inflight", l.ip)}
					title={t("dev.th.in_flight_title")}
				/>
				{`${l.in_flight} / ${l.window}`}
			</span>,
			"num is-inflight",
		),
		cell(l.nak_count, "num is-naks"),
		cell(`${((l.cc_loss_permille ?? 0) / 10).toFixed(1)}%`, "num is-loss"),
		cell(
			quality === undefined ? (
				"—"
			) : (
				<span
					class="quality-cell"
					title={t("dev.link_score", { score: formatScore(l.score ?? 0) })}
				>
					<meter class="quality-meter" min={0} max={100} value={quality} />
				</span>
			),
			"num is-quality",
		),
	];
}

/** One direction's transfer-rate cell: a sparkline of the recent 1 Hz
 * samples plus the current rate — the interface's live throughput (relay
 * role, from the `network.traffic` push), same design as the ctrlink relay
 * card's Speed column. `undefined` until the first sample arrives. */
function trafficCell(
	host: DeviceCard,
	key: "rx" | "tx",
	iface: string,
	v: number | undefined,
): m.Vnode {
	const dirTitle = t(key === "rx" ? "dev.th.rx_title" : "dev.th.tx_title");
	return (
		<td class="traffic-col num" title={dirTitle}>
			{v !== undefined ? (
				<span class="spark-cell">
					<Sparkline points={seriesOf(host, key, iface)} title={dirTitle} />
					{formatBitrate(v)}
				</span>
			) : (
				<span class="muted">—</span>
			)}
		</td>
	);
}

function linkHeader(showBond: boolean, showTraffic: boolean): m.Vnode {
	const th = (text: string, title?: string, cls?: string) => (
		<th class={`link-col ${cls ?? ""}`.trim()} title={title}>
			{text}
		</th>
	);
	return (
		<thead>
			<tr>
				{showBond ? <th>{t("dev.th.bond")}</th> : null}
				<th class="is-iface">{t("dev.th.interface")}</th>
				<th class="is-signal">{t("dev.signal")}</th>
				<th class="is-network">{t("dev.th.network")}</th>
				{showTraffic ? (
					<th class="traffic-col num is-rx" title={t("dev.th.rx_title")}>
						{t("dev.th.rx")}
					</th>
				) : null}
				{showTraffic ? (
					<th class="traffic-col num is-tx" title={t("dev.th.tx_title")}>
						{t("dev.th.tx")}
					</th>
				) : null}
				{th(t("dev.th.link"))}
				{th(t("mgmt.th_bitrate"))}
				{th("RTT", undefined, "is-rtt")}
				{th(t("dev.th.in_flight"), t("dev.th.in_flight_title"), "is-inflight")}
				{th(t("dev.th.naks"), undefined, "is-naks")}
				{th(t("dev.th.loss"), undefined, "is-loss")}
				{th(t("dev.th.quality"), undefined, "is-quality")}
			</tr>
		</thead>
	);
}

/**
 * One CtrLink TUN (an encoder tunnel to a shared relay interface) as a row in
 * the same design as the device's own interfaces. Like the own interfaces it
 * is bondable (`modems.toggle` by TUN name — the TUN is a regular interface to
 * the routing layer) while the srtla module wants the bond; the SRTLA link
 * columns resolve from the tunnel IP (the TUN IP is registered as an uplink,
 * so `links` holds its stats).
 */
function tunnelRow(
	host: DeviceCard,
	selected: Set<string>,
	showBond: boolean,
	showTraffic: boolean,
	tun: CtrlinkStreamerTunnelStatus,
	links: Map<string, SrtlaLinkStats>,
	traffic: Map<string, { rxBytesPerSec: number; txBytesPerSec: number }>,
	total: number,
	best: number,
): m.Vnode {
	const busyKey = `iface:${tun.interfaceName}`;
	return (
		<tr key={`mstun:${tun.interfaceName}:${tun.interfaceAddress}`}>
			{showBond ? (
				<td>
					<input
						type="checkbox"
						checked={selected.has(tun.interfaceName)}
						disabled={host.busy.has(busyKey)}
						title={t("dev.include_in_bond")}
						onchange={() =>
							void host.act(busyKey, "modems.toggle", {
								iface: tun.interfaceName,
							})
						}
					/>
				</td>
			) : null}
			<td class="is-iface">
				{tun.interfaceName}
				<span class="iface-sub muted">
					{tun.interfaceAddress ? `${tun.interfaceAddress}/24` : null}
					{" → "}
					{tun.relayHost}:{tun.relayPort}
				</span>
			</td>
			<td class="is-signal">—</td>
			<td class="is-network">—</td>
			{showTraffic
				? trafficCell(
						host,
						"rx",
						tun.interfaceName,
						traffic.get(tun.interfaceName)?.rxBytesPerSec,
					)
				: null}
			{showTraffic
				? trafficCell(
						host,
						"tx",
						tun.interfaceName,
						traffic.get(tun.interfaceName)?.txBytesPerSec,
					)
				: null}
			{linkCells(host, links.get(tun.interfaceAddress), total, best)}
		</tr>
	);
}

/** One "own interface" table row: bond checkbox, identity, signal, network,
 * the optional traffic columns and the link stat cells. */
function ownIfaceRow(
	host: DeviceCard,
	selected: Set<string>,
	showBond: boolean,
	showTraffic: boolean,
	i: Iface,
	isDefaultRoute: boolean,
	links: Map<string, SrtlaLinkStats>,
	traffic: Map<string, { rxBytesPerSec: number; txBytesPerSec: number }>,
	total: number,
	best: number,
): m.Vnode {
	const busyKey = `iface:${i.iface}`;
	const sub = [
		i.cidr,
		i.modemIndex !== undefined
			? t("dev.iface_modem", { index: i.modemIndex })
			: null,
	]
		.filter(Boolean)
		.join(" · ");
	const network = [i.operatorName, i.accessTech].filter(Boolean).join(" · ");
	return (
		<tr
			key={`${i.iface}:${i.ip}`}
			class={[
				showBond && selected.has(i.iface) ? "selected" : "",
				isDefaultRoute ? "default-route" : "",
			]
				.filter(Boolean)
				.join(" ")}
		>
			{showBond ? (
				<td>
					<input
						type="checkbox"
						checked={selected.has(i.iface)}
						disabled={host.busy.has(busyKey)}
						title={t("dev.include_in_bond")}
						onchange={() =>
							void host.act(busyKey, "modems.toggle", {
								iface: i.iface,
							})
						}
					/>
				</td>
			) : null}
			<td class="is-iface">
				{i.iface}
				{isDefaultRoute ? (
					<span class="default-route-label">{t("dev.default_route")}</span>
				) : null}
				{i.speed ? (
					<small class="muted">{` · ${formatSpeed(i.speed)}`}</small>
				) : null}
				{sub ? <span class="iface-sub muted">{sub}</span> : null}
			</td>
			<td class="is-signal">{signal(host, i.iface, i.signalQuality)}</td>
			<td class="is-network">{network || "—"}</td>
			{showTraffic
				? trafficCell(host, "rx", i.iface, traffic.get(i.iface)?.rxBytesPerSec)
				: null}
			{showTraffic
				? trafficCell(host, "tx", i.iface, traffic.get(i.iface)?.txBytesPerSec)
				: null}
			{linkCells(host, links.get(i.ip), total, best)}
		</tr>
	);
}

/** endpoint address → owning relay host: the relay's `host`, its mDNS
 * `hostname` and every one of its shared endpoint addresses. */
function relayEndpointIndex(
	relays: readonly {
		host: string;
		hostname?: string;
		interfaces: { address: string }[];
	}[],
): Map<string, string> {
	const index = new Map<string, string>();
	for (const r of relays) {
		for (const addr of [
			r.host,
			r.hostname,
			...r.interfaces.map((ep) => ep.address),
		]) {
			if (addr && !index.has(addr)) index.set(addr, r.host);
		}
	}
	return index;
}

/** The per-relay part of the interfaces table: a group-header row per relay
 * (socket dot, host name, last-seen) followed by that relay's live TUN rows,
 * or a "no tunnels" span row when the relay reports none. */
function relaySections(
	host: DeviceCard,
	selected: Set<string>,
	showBond: boolean,
	showTraffic: boolean,
	links: Map<string, SrtlaLinkStats>,
	traffic: Map<string, { rxBytesPerSec: number; txBytesPerSec: number }>,
	total: number,
	best: number,
	relays: CtrlinkDiscoveredRelay[],
	tunnelsByRelay: Map<string, CtrlinkStreamerTunnelStatus[]>,
	groupHeader: (key: string, label: m.Children) => m.Vnode,
	cols: number,
): m.Vnode[] {
	return relays.flatMap((r): m.Vnode[] => {
		const relTuns = tunnelsByRelay.get(r.host) ?? [];
		return [
			groupHeader(
				`grp:${r.host}`,
				<>
					<span
						class={`ws-dot${r.wsConnected ? " is-on" : ""}`}
						title={
							r.wsConnected
								? t("dev.net_ws_connected")
								: t("dev.net_ws_offline")
						}
					/>
					{r.hostname ?? r.host}
					{r.hostname ? <small class="muted"> · {r.host}</small> : null}
					{r.lastSeen ? (
						<small class="muted" title={t("dev.net_last_seen")}>
							{" "}
							· {since(r.lastSeen)}
						</small>
					) : null}
				</>,
			),
			...(relTuns.length
				? relTuns.map((tun) =>
						tunnelRow(
							host,
							selected,
							showBond,
							showTraffic,
							tun,
							links,
							traffic,
							total,
							best,
						),
					)
				: [
						<tr key={`grpnone:${r.host}`}>
							<td colspan={cols} class="muted">
								{t("dev.mstun_none")}
							</td>
						</tr>,
					]),
		];
	});
}

/** The interfaces + per-relay CtrLink TUN table. The streamer runs
 * permanently on encoders (no start/stop controls): the TUN rows reflect its
 * live state and reconcile automatically as relays announce. */
function interfacesCard(host: DeviceCard, status: NetworkStatus): m.Vnode {
	// The bond column serves the srtla module's source routing — its only
	// consumer. Show it only while srtla is enabled on this device (no srtla
	// slice at all on roles without the module, e.g. the relay).
	const showBond = host.st.status?.modules?.["srtla"]?.enabled === true;
	const selected = new Set(
		showBond ? (status.selected ?? []).map((i: Iface) => i.iface) : [],
	);
	// The transfer-rate columns: the relay's own uplink throughput — the same
	// live-traffic view the ctrlink relay card shows, on every interface.
	const showTraffic = roleServes(host.st.status?.role, "ctrlink_relay");
	const traffic = new Map(
		(trafficFrame(host)?.rates ?? []).map((r) => [
			r.iface,
			{ rxBytesPerSec: r.rxBytesPerSec, txBytesPerSec: r.txBytesPerSec },
		]),
	);
	const BOND_COLUMNS = showBond ? 1 : 0;
	const TRAFFIC_COLUMNS = showTraffic ? 2 : 0;
	const frame = statsFrame(host);
	const live = frame?.data.stats ?? null;
	const stale = !!live && frame?.at && Date.now() - frame.at > STATS_STALE_MS;
	const links = new Map((live?.links ?? []).map((l) => [l.ip, l]));
	const total = (live?.links ?? []).reduce(
		(sum, l) => sum + (l.bitrate_bytes_per_sec || 0),
		0,
	);
	// The best score in the push — the ranking the level bands read against.
	const best = (live?.links ?? []).reduce(
		(top, l) => Math.max(top, l.score ?? 0),
		0,
	);
	const defaultRouteRow = defaultRouteRowIndex(
		status.interfaces,
		status.defaultRouteInterface,
		status.defaultRouteSourceIp,
	);
	// The encoder's CtrLink TUNs publish their live view on
	// `status.state.ctrlinkStreamer` (the streamer backend's `status()`), which
	// is merged into every card's live status. Their TUN interfaces (e.g.
	// `relay0_wg0`) are tunnels to a relay's shared uplink, not the machine's
	// own interfaces — they also appear in the OS `status.interfaces` list, so
	// we list each one under its relay group (below) and hide it from "Own
	// interfaces". The name rule (`isCtrlinkTun`) catches them even when the
	// streamer isn't reporting them live yet; `tunnelIfaceNames` additionally
	// hides whatever the streamer currently reports, by exact name.
	const streamer = host.st.status?.state?.ctrlinkStreamer as
		| {
				runtime?: Pick<
					CtrlinkStreamerRuntimeStatus,
					"tunnels" | "lastMdnsAnnounceAt" | "lastUdpAnnounceAt"
				>;
		  }
		| undefined;
	const tunnelIfaceNames = new Set(
		(streamer?.runtime?.tunnels ?? []).map((t) => t.interfaceName),
	);
	const rows = status.interfaces.flatMap((i, index) =>
		isCtrlinkTun(i.iface) || tunnelIfaceNames.has(i.iface)
			? []
			: [
					ownIfaceRow(
						host,
						selected,
						showBond,
						showTraffic,
						i,
						index === defaultRouteRow,
						links,
						traffic,
						total,
						best,
					),
				],
	);

	const relays = status.registeredRelays ?? [];

	// Group the encoder's live TUNs by the relay they tunnel to, so each relay
	// group shows its tunnels in the same table as the own interfaces. A TUN's
	// `relayHost` is the relay the TUN connects to, named by *whichever form*
	// the control channel resolved at offer time — the relay's canonical `host`,
	// its mDNS `hostname`, or one of its shared endpoint addresses (e.g. a
	// relay on 192.168.1.136 exposing endpoint 192.168.225.12 as a second
	// tunnel). The registry's `host` can also flip between hostname and IP as
	// a relay re-advertises, so a stale key would otherwise orphan the tunnel
	// (grouped under a key no relay owns) and hide it from the UI. Resolve the
	// owning relay by matching against every relay's host, hostname, and
	// interface addresses.
	const relayEndpointHosts = relayEndpointIndex(relays);
	const tunnelsByRelay = new Map<string, CtrlinkStreamerTunnelStatus[]>();
	for (const tun of streamer?.runtime?.tunnels ?? []) {
		const relayHost = relayEndpointHosts.get(tun.relayHost) ?? tun.relayHost;
		const list = tunnelsByRelay.get(relayHost) ?? [];
		list.push(tun);
		tunnelsByRelay.set(relayHost, list);
	}

	// One flat, uniformly-keyed list of <tr> rows for a single table: the
	// "Own interfaces" group header + own rows, then a group-header row per
	// relay followed by that relay's tunnel rows. A single <tbody>{rows} keeps
	// Mithril's fragment rule happy (one keyed-fragment child).
	const groupHeader = (key: string, label: m.Children): m.Vnode => (
		<tr class="iface-group-header" key={key}>
			<th colspan={3 + BOND_COLUMNS + TRAFFIC_COLUMNS + LINK_COLUMNS}>
				{label}
			</th>
		</tr>
	);
	// The encoder's own self-announce freshness (how recently it told the
	// relays it's here) — encoder role only; mirrors the relay card.
	const selfAnnounceRow = streamer?.runtime
		? groupHeader(
				"grp:self",
				<>
					<span class="muted">{t("dev.net_self_announce")}</span> mDNS{" "}
					{since(streamer.runtime.lastMdnsAnnounceAt)} · UDP{" "}
					{since(streamer.runtime.lastUdpAnnounceAt)}
				</>,
			)
		: null;
	const tbodyRows: m.Vnode[] = [
		...(selfAnnounceRow ? [selfAnnounceRow] : []),
		groupHeader("grp:own", t("dev.own_interfaces")),
		...(rows.length
			? rows
			: [
					<tr key="own:empty">
						<td
							colspan={3 + BOND_COLUMNS + TRAFFIC_COLUMNS + LINK_COLUMNS}
							class="muted"
						>
							{t("dev.no_interfaces")}
						</td>
					</tr>,
				]),

		...relaySections(
			host,
			selected,
			showBond,
			showTraffic,
			links,
			traffic,
			total,
			best,
			relays,
			tunnelsByRelay,
			groupHeader,
			3 + BOND_COLUMNS + TRAFFIC_COLUMNS + LINK_COLUMNS,
		),
	];

	return (
		<Card
			title={t("dev.card.interfaces")} icon={moduleIcon("network")}
			headActions={
				stale && (
					<Badge
						text={t("dev.stale", {
							time: since(frame?.at ?? 0),
						})}
						kind="warn"
					/>
				)
			}
		>
			<table class={live ? "" : "no-stats"}>
				{linkHeader(showBond, showTraffic)}
				<tbody>{tbodyRows}</tbody>
			</table>
		</Card>
	);
}

const networkDashboardWidgets: DeviceDashboardWidget[] = [
	{
		type: "network",
		available: (device) => roleServesOrLegacy(device.role, "network"),
		defaultSize: { w: 4, h: 5 },
		minSize: { w: 3, h: 3 },
		body: ({ card: host, status }) =>
			status ? interfacesCard(host, status as unknown as NetworkStatus) : null,
	},
];

const networkModule: FrontendModule = {
	id: "network",
	kind: "device-card",
	title: "Network",
	order: 15,
	log,
	handleEvent(event, data, host) {
		if (!host) return;
		// Live SRTLA link metrics → per-link (by source IP) sparklines.
		if (event === "stream.stats") {
			const frame = data as
				| { stats?: { links?: SrtlaLinkStats[] } | null }
				| undefined;
			const links = frame?.stats?.links;
			if (!Array.isArray(links)) return;
			for (const l of links) {
				pushSample(host, "bitrate", l.ip, l.bitrate_bytes_per_sec || 0);
				pushSample(host, "rtt", l.ip, l.rtt_ms || 0);
				pushSample(host, "inflight", l.ip, l.in_flight || 0);
			}
			return;
		}
		// Relay-role transfer rates → per-interface (by name) sparklines.
		if (event === "network.traffic") {
			const frame = data as TrafficFrame | undefined;
			if (!frame || !Array.isArray(frame.rates)) return;
			for (const r of frame.rates) {
				pushSample(host, "rx", r.iface, r.rxBytesPerSec);
				pushSample(host, "tx", r.iface, r.txBytesPerSec);
			}
			return;
		}
		// Interface signal quality → per-interface (by name) sparkline.
		if (event === "status") {
			const status = data as unknown as NetworkStatus;
			for (const i of status.interfaces ?? [])
				if (i.signalQuality !== undefined)
					pushSample(host, "signal", i.iface, i.signalQuality);
		}
	},
	available: (status) => roleServes(status.role, "network"),
	dashboardWidgets: networkDashboardWidgets,
	defaultSize: { w: 4, h: 5 },
	minSize: { w: 3, h: 3 },
	component: (status) =>
		interfacesCard(card, status as unknown as NetworkStatus),
};

export default networkModule;
