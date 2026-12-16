/* Encoder card: status rows, the stream form and bitrate control. */

import {
	Actions,
	Badge,
	Break,
	Button,
	Card,
	Checkbox,
	CheckField,
	type Child,
	DefinitionList,
	Field,
	FieldGroup,
	Form,
	Input,
	numberAttrs,
	Options,
	Select,
} from "@ui/components/";
import { OutlineIcon } from "@ui/components/icons";
import { card, type DeviceCard } from "@ui/device/store";
import { t } from "@ui/i18n";
import type { MithrilJSXComponent } from "@ui/jsx";
import { formatBitrate, optionalNumber, since } from "@ui/util";
import { moduleIcon } from "@ui/module_icon";
import m from "mithril";
import type {
	DeviceDashboardWidget,
	FrontendModule,
} from "@shared/contracts/frontend_module";
import type { DeviceSummary, Role } from "@shared/contracts/wire";
import { roleServes, roleServesOrLegacy } from "@shared/ui/role_view";
import { isPlainObject } from "@shared/util";
import log from "./log";
import type {
	CeraBalancer,
	EncoderDeviceSummary,
	EncoderSink,
	EncoderState,
	EncoderStatus,
	Pipeline,
	SrtlaOptions,
	SrtlaStats,
	SrtlaStatsEvent,
} from "./types";
import { BITRATE_KBPS } from "./types";
import "./styles.css";

/** The role pictogram (the summary column header and the role tag share it). */
const encoderIcon = () => (
	<OutlineIcon class="role-icon role-icon-encoder">
		<rect x="2" y="6" width="14" height="12" rx="2" />
		<path d="M16 10.5 22 7v10l-6-3.5z" />
	</OutlineIcon>
);

interface EncoderFields {
	sink: EncoderSink;
	pipeline: string;
	minBitrate: string;
	maxBitrate: string;
	latency: string;
	delay: string;
	streamid: string;
	encHost: string;
	encPort: string;
	audioSource: string;
	audioCodec: string;
	bitrateOverlay: boolean;
}

interface EncoderCardState {
	fields: EncoderFields;
	cera: {
		balancer: CeraBalancer;
		adaptive: Record<string, string>;
		aimd: Record<string, string>;
	};
	touched: Set<string>;
	pipelines: Pipeline[];
	pipelineDir: string;
	pipelinesLoaded: boolean;
	role?: Role;
}

const encoderStates = new WeakMap<DeviceCard, EncoderCardState>();

/** The card's last status push, as the encoder module reads it. */
const currentStatus = (host: DeviceCard): EncoderStatus | null =>
	host.st.status as EncoderStatus | null;

function isSrtlaStats(value: unknown): value is SrtlaStats {
	return (
		isPlainObject(value) &&
		typeof value.active_links === "number" &&
		typeof value.total_links === "number" &&
		typeof value.total_in_flight === "number" &&
		typeof value.total_window === "number" &&
		Array.isArray(value.links)
	);
}

function isSrtlaStatsEvent(value: unknown): value is SrtlaStatsEvent {
	return (
		isPlainObject(value) &&
		typeof value.at === "number" &&
		(value.stats === null || isSrtlaStats(value.stats))
	);
}

/** The last pushed 1 Hz per-link stats frame, if any. */
const statsFrame = (host: DeviceCard) => {
	const entry = host.st.events.get("stream.stats");
	return entry && isSrtlaStatsEvent(entry.data)
		? { ...entry, value: entry.data }
		: undefined;
};

/** The srtla leg's last reported stats, while the leg runs. */
const liveStats = (host: DeviceCard) =>
	currentStatus(host)?.state.srtla.running
		? (statsFrame(host)?.value.stats ?? null)
		: null;

/** Scheduler options: the saved settings, else what the running SRTLA sink reports, else its defaults. */
const modeValue = (host: DeviceCard): string =>
	currentStatus(host)?.state.streamOptions?.mode ??
	liveStats(host)?.mode ??
	"enhanced";

async function setOption(
	host: DeviceCard,
	key: keyof SrtlaOptions,
	value: string | boolean,
): Promise<void> {
	const result = await host.act<{ options: SrtlaOptions }>(
		`srtla-${key}`,
		"stream.options",
		{ [key]: value },
	);
	// The status push is debounced; do not flash the old value until it arrives
	const status = currentStatus(host);
	if (result && status) status.state.streamOptions = result.options;
}

function controlBadge(status: EncoderStatus): Child {
	const c = status.srtlaControl;
	if (c?.connected) return <Badge text={t("dev.connected")} kind="on" />;
	if (c?.supported)
		return <Badge text={t("dev.control_connecting")} kind="warn" />;
	return (
		<span class="muted" title={t("dev.control_unavailable_title")}>
			{t("dev.control_unavailable")}
		</span>
	);
}

function encoderState(host: DeviceCard): EncoderCardState {
	let state = encoderStates.get(host);
	if (!state) {
		state = {
			fields: {
				sink: "srtla",
				pipeline: "",
				minBitrate: "",
				maxBitrate: "",
				latency: "",
				delay: "",
				streamid: "",
				encHost: "",
				encPort: "",
				audioSource: "",
				audioCodec: "aac",
				bitrateOverlay: false,
			},
			cera: {
				balancer: "adaptive",
				adaptive: {
					incrStep: "",
					decrStep: "",
					incrInterval: "",
					decrInterval: "",
				},
				aimd: {
					incrStep: "",
					decrMult: "",
					incrInterval: "",
					decrInterval: "",
				},
			},
			touched: new Set(),
			pipelines: [],
			pipelineDir: "",
			pipelinesLoaded: false,
		};
		encoderStates.set(host, state);
	}
	return state;
}

const EncoderIssueBadge = {
	view: ({ attrs: { e } }) => {
		if (!e.running) return <Badge text={t("dev.badge.stopped")} kind="off" />;
		if (!e.pid && e.restarts)
			return <Badge text={t("dev.badge.restarting")} kind="warn" />;
		return null;
	},
} as MithrilJSXComponent<{ e: EncoderState }>;

function hasEncoderIssue(encoder: EncoderState): boolean {
	return !encoder.running || (!encoder.pid && !!encoder.restarts);
}

const encoderDashboardWidgets: DeviceDashboardWidget[] = [
	{
		type: "encoder",
		available: (device) => roleServesOrLegacy(device.role, "encoder"),
		defaultSize: { w: 6, h: 5 },
		minSize: { w: 4, h: 4 },
		body: ({ card: host, status }) =>
			status ? encoderCardBody(host, status as EncoderStatus) : null,
		badge: ({ device, status }) => {
			const encoder =
				(device as EncoderDeviceSummary).encoder ??
				(status as EncoderStatus | undefined)?.state.encoder;
			if (!encoder)
				return (
					<Badge
						text={status ? t("dash.widget_waiting") : t("dev.badge.offline")}
						kind={status ? "" : "off"}
					/>
				);
			return (
				<Badge
					text={
						encoder.running ? t("dev.badge.online") : t("dev.badge.stopped")
					}
					kind={encoder.running ? "on" : "warn"}
				/>
			);
		},
	},
];

const encoderSummaryColumns = [
	{
		id: "stream",
		order: 0,
		available: (device: DeviceSummary) => roleServes(device.role, "encoder"),
		header: () => t("mgmt.th.stream"),
		cell: (device: DeviceSummary) => {
			if (!device.online) return "—";
			const { encoder, activeLinks } = device as EncoderDeviceSummary;
			if (!encoder) return "—";
			if (hasEncoderIssue(encoder)) return <EncoderIssueBadge e={encoder} />;
			if (encoder.config?.sink !== "srt" && activeLinks === 0)
				return <Badge text={t("dev.badge.no_links")} kind="warn" />;
			return <Badge text={t("dev.badge.live")} kind="on" />;
		},
	},
	{
		id: "bitrate",
		order: 10,
		available: () => true,
		header: () => t("mgmt.th_bitrate"),
		cell: (device: DeviceSummary) => {
			const { encoder, bitrate, maxBitrate } = device as EncoderDeviceSummary;
			const live =
				device.online &&
				encoder?.config?.sink !== "srt" &&
				bitrate !== undefined
					? formatBitrate(bitrate)
					: null;
			const max =
				maxBitrate !== undefined
					? t("dev.max_value", {
							value: formatBitrate(maxBitrate * 125),
						})
					: null;
			if (live && max)
				return (
					<span>
						{live} / <span class="muted">{max}</span>
					</span>
				);
			return live ?? max ?? "—";
		},
	},
	{
		id: "encoder",
		order: 30,
		available: (device: DeviceSummary) => roleServes(device.role, "encoder"),
		header: () => [encoderIcon(), ` ${t("wtype.encoder")}`],
		cell: (device: DeviceSummary) => {
			const { encoder } = device as EncoderDeviceSummary;
			if (!encoder) return "—";
			return encoder.running ? (
				<Badge
					text={encoder.config?.pipeline ?? t("dev.badge.streaming")}
					kind="on"
				/>
			) : (
				<Badge text={t("dev.badge.stopped")} kind="warn" />
			);
		},
	},
];

function prefillString(current: string, value: unknown, field: string): string {
	if (current || value == null || value === "") return current;
	if ((document.activeElement as HTMLInputElement | null)?.name === field)
		return current;
	return String(value);
}

function syncEncoderForm(host: DeviceCard, status: EncoderStatus): void {
	const state = encoderState(host);
	const { fields, touched, cera } = state;
	const config = status.state.encoder.config;
	const stream = status.state.stream;

	if (state.role !== status.role) touched.clear();
	state.role = status.role;

	if (!touched.has("sink")) fields.sink = config?.sink ?? "srtla";
	fields.encHost = prefillString(
		fields.encHost,
		stream?.remoteHost ?? config?.host,
		"encHost",
	);
	fields.encPort = prefillString(
		fields.encPort,
		stream?.remotePort ?? config?.port,
		"encPort",
	);
	fields.minBitrate = prefillString(
		fields.minBitrate,
		config?.minBitrate ?? status.ceracoder?.minBitrate,
		"minBitrate",
	);
	fields.maxBitrate = prefillString(
		fields.maxBitrate,
		config?.maxBitrate,
		"maxBitrate",
	);
	fields.latency = prefillString(fields.latency, config?.latency, "latency");
	fields.delay = prefillString(fields.delay, config?.delay, "delay");
	fields.streamid = prefillString(
		fields.streamid,
		config?.streamid,
		"streamid",
	);

	if (!fields.pipeline && !touched.has("pipeline") && config?.pipeline)
		fields.pipeline = config.pipeline;
	if (!state.pipelines.some((pipeline) => pipeline.id === fields.pipeline))
		fields.pipeline = "";

	const savedAudioSource = config?.audioSource;
	const savedSourcePresent =
		!!savedAudioSource &&
		status.audioSources.some((source) => source.id === savedAudioSource);
	if (
		fields.audioSource &&
		!status.audioSources.some((source) => source.id === fields.audioSource)
	) {
		fields.audioSource = savedSourcePresent
			? savedAudioSource
			: (status.audioSources[0]?.id ?? "");
	} else if (
		!fields.audioSource &&
		!touched.has("audioSource") &&
		savedSourcePresent
	) {
		fields.audioSource = savedAudioSource;
	}
	if (!touched.has("audioCodec") && config?.audioCodec)
		fields.audioCodec = config.audioCodec;
	if (!touched.has("bitrateOverlay") && config)
		fields.bitrateOverlay = !!config.bitrateOverlay;

	const ceraConfig = status.ceracoder;
	if (ceraConfig) {
		if (!touched.has("balancer")) cera.balancer = ceraConfig.balancer;
		for (const group of ["adaptive", "aimd"] as const)
			for (const [key, value] of Object.entries(ceraConfig[group]))
				cera[group][key] = prefillString(
					cera[group][key] ?? "",
					value,
					`${group}.${key}`,
				);
	}
}

async function loadPipelines(host: DeviceCard): Promise<void> {
	const state = encoderState(host);
	if (state.pipelinesLoaded) return;
	state.pipelinesLoaded = true;
	const result = await host.act<
		{ dir: string; pipelines: Pipeline[] } | undefined
	>(null, "pipelines.list");
	if (!result || !Array.isArray(result.pipelines)) {
		state.pipelinesLoaded = false;
		return;
	}
	state.pipelineDir = result.dir;
	state.pipelines = result.pipelines;
	if (state.pipelines.length === 0) state.pipelinesLoaded = false;
	const current =
		state.fields.pipeline ||
		currentStatus(host)?.state.encoder.config?.pipeline ||
		"";
	state.fields.pipeline = state.pipelines.some(
		(pipeline) => pipeline.id === current,
	)
		? current
		: "";
	m.redraw();
}

const hasEncoderRole = (status: EncoderStatus) =>
	roleServes(status.role, "encoder");

// ----------------------------------------------------------------------
// Stream control (owns the encoder + stream start logic, shared with SRTLA)
// ----------------------------------------------------------------------

/** The pipeline currently selected in the form (or the default one). */
function selectedPipeline(host: DeviceCard): Pipeline | undefined {
	const state = encoderState(host);
	return state.pipelines.find(
		(pipeline) => pipeline.id === state.fields.pipeline,
	);
}

/** Submit the encoder / stream form: the chosen pipeline, bitrate, audio and target. */
function encoderStart(host: DeviceCard): void {
	const status = host.st.status;
	const { fields } = encoderState(host);
	if (!status) return;
	const pipeline = selectedPipeline(host);
	if (!fields.encHost || !fields.encPort) return;
	host.press("encoder-start", "stream.start", {
		sink: fields.sink,
		pipeline: fields.pipeline,
		minBitrate: optionalNumber(fields.minBitrate),
		maxBitrate: optionalNumber(fields.maxBitrate),
		latency: optionalNumber(fields.latency),
		delay: optionalNumber(fields.delay),
		streamid: fields.streamid || undefined,
		// Options the selected pipeline does not support are hidden; do not send their stale values
		audioSource: pipeline?.asrc ? fields.audioSource || undefined : "default",
		audioCodec: pipeline?.acodec ? fields.audioCodec || undefined : undefined,
		bitrateOverlay: pipeline?.overlay ? fields.bitrateOverlay : false,
		remoteHost: fields.encHost,
		remotePort: fields.encPort,
	});
}

/** Start / Stop buttons for the stream (encoder card). */
function streamButtons(host: DeviceCard): m.Children {
	const status = currentStatus(host);
	const canStart = !!status && !status.state.encoder.running;
	const canStop = !!status && status.state.encoder.running;
	return (
		<Actions>
			<Button
				label={t("ui.start")}
				type="submit"
				disabled={!canStart || host.pending("encoder-start")}
			/>
			<Button
				label={t("ui.stop")}
				class="danger"
				disabled={!canStop || host.pending("encoder-stop")}
				onclick={() => host.press("encoder-stop", "stream.stop")}
			/>
			<Button
				label={t("ui.reload")}
				disabled={!canStop || host.pending("encoder-reload")}
				onclick={() => host.press("encoder-reload", "stream.reload")}
			/>
		</Actions>
	);
}

// ----------------------------------------------------------------------
// Encoder bitrate control
// ----------------------------------------------------------------------
type Param = readonly [key: string, labelKey: string, attrs: m.Attributes];
const BITRATE_ATTRS = (placeholder: string) =>
	numberAttrs(BITRATE_KBPS.min, BITRATE_KBPS.max, placeholder, 100);
const STEP = (placeholder: string) => numberAttrs(1, 10000, placeholder);
const INTERVAL = (placeholder: string) => numberAttrs(10, 60000, placeholder);
const CERA_PARAMS: Record<Exclude<CeraBalancer, "fixed">, readonly Param[]> = {
	adaptive: [
		["incrStep", "dev.field.cera_incr_step", STEP("30")],
		["decrStep", "dev.field.cera_decr_step", STEP("100")],
		["incrInterval", "dev.field.cera_incr_interval", INTERVAL("500")],
		["decrInterval", "dev.field.cera_decr_interval", INTERVAL("200")],
	],
	aimd: [
		["incrStep", "dev.field.cera_incr_step", STEP("50")],
		["incrMult", "dev.field.cera_incr_mult", numberAttrs(0, 1, "0.75", 0.01)],
		["incrInterval", "dev.field.cera_incr_interval", INTERVAL("500")],
		["decrInterval", "dev.field.cera_decr_interval", INTERVAL("200")],
	],
};

const numbers = (group: Record<string, string>) =>
	Object.fromEntries(
		Object.entries(group).map(([k, v]) => [k, optionalNumber(v)]),
	);

function ceracoderControls(host: DeviceCard): m.Children {
	const { cera, touched } = encoderState(host);
	const group = cera.balancer === "fixed" ? null : cera.balancer;
	return (
		<FieldGroup legend={t("dev.cera_section")}>
			<Field
				label={t("dev.field.balancer")}
				control={
					<Select
						target={cera}
						prop="balancer"
						onChange={() => touched.add("balancer")}
					>
						<Options
							pairs={(["adaptive", "fixed", "aimd"] as const).map((b) => [
								b,
								t(`dev.balancer.${b}`),
							])}
						/>
					</Select>
				}
			/>
			<Break />
			{group &&
				CERA_PARAMS[group].map(([key, labelKey, attrs]) => (
					<Field
						key={`${group}.${key}`}
						label={t(labelKey)}
						control={
							<Input
								target={cera[group] as Record<string, string>}
								prop={key}
								{...attrs}
								name={`${group}.${key}`}
							/>
						}
					/>
				))}
			<Actions>
				<Button
					label={t("dev.apply_cera")}
					class="secondary"
					disabled={
						!host.st.status?.ceracoder || host.pending("ceracoder-apply")
					}
					onclick={() =>
						host.press("ceracoder-apply", "ceracoder.set", {
							balancer: cera.balancer,
							adaptive: numbers(cera.adaptive),
							aimd: numbers(cera.aimd),
						})
					}
				/>
			</Actions>
		</FieldGroup>
	);
}

// ----------------------------------------------------------------------
// Card
// ----------------------------------------------------------------------
const stateBadge = ({ state: { encoder } }: EncoderStatus): m.Vnode =>
	hasEncoderIssue(encoder) ? (
		<EncoderIssueBadge e={encoder} />
	) : (
		<Badge text={t("dev.badge.streaming")} kind="on" />
	);

function pipelineOptions(host: DeviceCard): m.Children {
	const { pipelines, pipelineDir } = encoderState(host);
	const groups = new Map<string, Pipeline[]>();
	for (const p of pipelines)
		groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
	if (!groups.size)
		return (
			<option
				value=""
				disabled={true}
			>{`${t("dev.no_pipelines", { directory: pipelineDir })} ${t("dev.no_pipelines_hint")}`}</option>
		);
	return [...groups].map(([group, list]) => {
		const opts = (
			<Options
				key={group || "ungrouped"}
				pairs={list.map((p) => [p.id, p.name])}
			/>
		);
		return group ? (
			<optgroup key={group} label={group}>
				{opts}
			</optgroup>
		) : (
			opts
		);
	});
}

function statusRows(
	host: DeviceCard,
	status: EncoderStatus,
): [string, Child][] {
	const { fields } = encoderState(host);
	const { encoder: e, srtla, stream } = status.state;
	const cfg = e.config;
	const audioName = status.audioSources.find(
		(a) => a.id === fields.audioSource,
	)?.name;
	return [
		[t("dev.row.state"), stateBadge(status)],
		[
			t("dev.row.encoder"),
			[
				status.encoderName ?? (status.ceracoder ? "ceracoder" : "belacoder"),
				// A short "v" marker keeps the version visually distinct from a name
				status.encoderVersion ? ` v${status.encoderVersion}` : "",
			].join(""),
		],
		[t("dev.row.pipeline"), cfg?.pipeline],
		[t("dev.field.output_transport"), (cfg?.sink ?? "srtla").toUpperCase()],
		[
			t("dev.row.target"),
			e.running && stream ? `${stream.remoteHost}:${stream.remotePort}` : null,
		] as [string, Child],
		[
			t("dev.row.bitrate"),
			cfg &&
				t("dev.minmax_kbps", {
					min:
						cfg.minBitrate ?? status.ceracoder?.minBitrate ?? BITRATE_KBPS.min,
					max: cfg.maxBitrate,
				}),
		],
		[
			t("dev.row.latency"),
			cfg &&
				t("dev.latency_audio", {
					latency: cfg.latency,
					audioDelay: cfg.delay,
				}),
		],
		[
			t("dev.row.audio"),
			cfg &&
				`${audioName ?? cfg.audioSource ?? t("dev.audio_pipeline_default")}, ${(cfg.audioCodec ?? "aac").toUpperCase()}`,
		],
		[t("mlog.done.started"), e.running ? since(e.startedAt) : null],
		[t("dev.row.restarts"), e.running ? (e.restarts ?? 0) : null],
		[
			t("dev.reloads"),
			srtla?.running
				? t("dev.reloads_detail", {
						reloads: srtla.reloadCount ?? 0,
						last: since(srtla.lastReloadAt),
					})
				: null,
		],
		[t("dev.control"), srtla?.running ? controlBadge(status) : null],
	];
}

/** The video field group: pipeline pick, plus the overlay-bitrate toggle when the selected pipeline carries an overlay. */
function videoGroup(
	host: DeviceCard,
	fields: EncoderFields,
	touched: Set<string>,
	pipeline: Pipeline | undefined,
): m.Children {
	return (
		<FieldGroup legend={t("dev.group.video")}>
			<Field
				label={t("dev.row.pipeline")}
				control={
					<Select
						target={fields}
						prop="pipeline"
						required={true}
						onChange={() => touched.add("pipeline")}
					>
						{pipelineOptions(host)}
					</Select>
				}
			/>
			{pipeline?.overlay && (
				<CheckField
					label={t("dev.field.bitrate_overlay")}
					control={
						<Checkbox
							target={fields}
							prop="bitrateOverlay"
							onChange={() => touched.add("bitrateOverlay")}
						/>
					}
				/>
			)}
		</FieldGroup>
	);
}

/** The bitrate field group: min/max picks and the apply-while-running button. */
function bitrateGroup(
	host: DeviceCard,
	status: EncoderStatus,
	fields: EncoderFields,
): m.Children {
	return (
		<FieldGroup legend={t("dev.row.bitrate")}>
			<Field
				label={t("dev.field.min_bitrate")}
				control={
					<Input
						target={fields}
						prop="minBitrate"
						{...BITRATE_ATTRS(String(BITRATE_KBPS.min))}
					/>
				}
			/>
			<Field
				label={t("dev.field.max_bitrate")}
				control={
					<span class="actions">
						<Input
							target={fields}
							prop="maxBitrate"
							{...BITRATE_ATTRS("5000")}
						/>
						<Button
							label={t("dev.apply_bitrate")}
							class="secondary"
							disabled={
								!status.state.encoder.running || host.pending("encoder-bitrate")
							}
							onclick={() =>
								host.press("encoder-bitrate", "encoder.bitrate", {
									minBitrate: optionalNumber(fields.minBitrate),
									maxBitrate: optionalNumber(fields.maxBitrate),
								})
							}
						/>
					</span>
				}
			/>
		</FieldGroup>
	);
}

/** The audio field group: source and codec picks when the pipeline has them, plus the delay field. */
function audioGroup(
	fields: EncoderFields,
	touched: Set<string>,
	pipeline: Pipeline | undefined,
	sources: EncoderStatus["audioSources"],
): m.Children {
	return (
		<FieldGroup legend={t("dev.row.audio")}>
			{pipeline?.asrc && (
				<Field
					label={t("dev.field.audio_source")}
					control={
						<Select
							target={fields}
							prop="audioSource"
							onChange={() => touched.add("audioSource")}
						>
							<Options pairs={sources.map((a) => [a.id, a.name])} />
						</Select>
					}
				/>
			)}
			{pipeline?.acodec && (
				<Field
					label={t("dev.field.audio_codec")}
					control={
						<Select
							target={fields}
							prop="audioCodec"
							onChange={() => touched.add("audioCodec")}
						>
							<Options
								pairs={[
									["aac", "AAC"],
									["opus", "Opus"],
								]}
							/>
						</Select>
					}
				/>
			)}
			<Field
				label={t("dev.field.audio_delay")}
				control={
					<Input
						target={fields}
						prop="delay"
						{...numberAttrs(-2000, 2000, "0")}
					/>
				}
			/>
		</FieldGroup>
	);
}

/** The output field group: transport, destination picks, latency and the SRTLA scheduler. */
function outputGroup(
	host: DeviceCard,
	status: EncoderStatus,
	fields: EncoderFields,
	touched: Set<string>,
): m.Children {
	return (
		<FieldGroup legend={t("dev.group.output")}>
			<Field
				label={t("dev.field.output_transport")}
				control={
					<Select
						target={fields}
						prop="sink"
						disabled={status.state.encoder.running}
						onChange={() => touched.add("sink")}
					>
						<Options
							pairs={[
								["srt", "SRT"],
								["srtla", "SRTLA"],
							]}
						/>
					</Select>
				}
			/>
			<Field
				label={t("dev.field.stream_host")}
				control={
					<Input
						target={fields}
						prop="encHost"
						placeholder="relay"
						required={true}
					/>
				}
			/>
			<Field
				label={t("dev.field.output_port")}
				control={
					<Input
						target={fields}
						prop="encPort"
						placeholder="6000"
						required={true}
					/>
				}
			/>
			<Break />
			<Field
				label={t("dev.field.srt_latency")}
				control={
					<Input
						target={fields}
						prop="latency"
						{...numberAttrs(100, 10000, "2000", 100)}
					/>
				}
			/>
			<Field
				label={t("dev.field.stream_id")}
				control={
					<Input
						target={fields}
						prop="streamid"
						placeholder={t("ui.optional")}
					/>
				}
			/>
			<Break />
			{fields.sink === "srtla" && (
				<Field
					label={t("dev.scheduler")}
					control={
						<select
							disabled={host.pending("srtla-mode")}
							value={modeValue(host)}
							onchange={(e: Event) =>
								void setOption(
									host,
									"mode",
									(e.target as HTMLSelectElement).value,
								)
							}
						>
							<Options
								pairs={[
									["enhanced", t("dev.scheduler_enhanced")],
									["classic", t("dev.scheduler_classic")],
								]}
							/>
						</select>
					}
				/>
			)}
		</FieldGroup>
	);
}

export function encoderCardBody(
	host: DeviceCard,
	status: EncoderStatus,
): m.Vnode {
	const { fields, touched } = encoderState(host);
	const pipeline = selectedPipeline(host);
	return (
		<Card title={t("wtype.encoder")} icon={moduleIcon("encoder")} class="mod-encoder">
			<DefinitionList rows={statusRows(host, status)} />
			<Form onSubmit={() => encoderStart(host)}>
				{videoGroup(host, fields, touched, pipeline)}
				{bitrateGroup(host, status, fields)}
				{status.ceracoder && ceracoderControls(host)}
				{audioGroup(fields, touched, pipeline, status.audioSources)}
				{outputGroup(host, status, fields, touched)}
				<Break />
				{streamButtons(host)}
			</Form>
		</Card>
	);
}

const encoderModule: FrontendModule = {
	id: "encoder",
	kind: "device-card",
	title: "Encoder",
	order: 10,
	available: (status) => roleServes(status.role, "encoder"),
	dashboardWidgets: encoderDashboardWidgets,
	deviceSummaryColumns: encoderSummaryColumns,
	log,
	defaultSize: { w: 6, h: 5 },
	minSize: { w: 4, h: 4 },
	component: (status) => encoderCardBody(card, status as EncoderStatus),
	handleEvent(event, _data, host) {
		if (!host) return;
		const state = encoderState(host);
		const status = currentStatus(host);
		if (event === "open") state.pipelinesLoaded = false;
		if (event === "status" && status) {
			status.state.encoder ??= { running: false };
			syncEncoderForm(host, status);
		}
		if (status && hasEncoderRole(status)) void loadPipelines(host);
	},
};

export default encoderModule;
