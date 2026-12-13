import {
	Checkbox,
	CheckField,
	Field,
	Input,
	numberAttrs,
	Options,
	Select,
} from "@ui/components/";
import { t } from "@ui/i18n";
import { inRange } from "@ui/util";
import m from "mithril";
import type { ModuleSetupStep } from "../../../shared/contracts/frontend_module";
import { attemptedSteps } from "../../../shared/setup_progress";
import { BITRATE_KBPS, type EncoderSetupInfo } from "./types";

const setupFields = {
	sink: "srtla",
	pipeline: "",
	minBitrate: String(BITRATE_KBPS.min),
	maxBitrate: "5000",
	audioSource: "",
	audioCodec: "aac",
	delay: "0",
	encoderHost: "",
	encoderPort: "6000",
	latency: "2000",
	streamid: "",
	bitrateOverlay: false,
};
const setupPort = numberAttrs(1, 65535);
const setupBitrate = {
	...numberAttrs(BITRATE_KBPS.min, BITRATE_KBPS.max, undefined, 100),
	required: true,
};

function bitratesValid(): boolean {
	const { minBitrate, maxBitrate } = setupFields;
	const { min, max } = BITRATE_KBPS;
	return (
		inRange(minBitrate, min, max) &&
		inRange(maxBitrate, min, max) &&
		Number(minBitrate) <= Number(maxBitrate)
	);
}

/** The video fields of the setup step: transport, pipeline and bitrates. */
function videoSetupFields(
	info: EncoderSetupInfo,
	attempted: boolean,
	invalidBitrate: boolean,
): m.Children {
	return (
		<>
			<Field
				label={t("dev.field.output_transport")}
				control={
					<Select target={setupFields} prop="sink">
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
				label={t("dev.row.pipeline")}
				required={true}
				invalid={attempted && !setupFields.pipeline}
				control={
					<Select target={setupFields} prop="pipeline" required={true}>
						<Options pairs={(info.pipelines ?? []).map((p) => [p.id, p.id])} />
					</Select>
				}
			/>
			<Field
				label={t("dev.field.min_bitrate")}
				required={true}
				invalid={invalidBitrate}
				control={
					<Input target={setupFields} prop="minBitrate" {...setupBitrate} />
				}
			/>
			<Field
				label={t("dev.field.max_bitrate")}
				required={true}
				invalid={invalidBitrate}
				control={
					<Input target={setupFields} prop="maxBitrate" {...setupBitrate} />
				}
			/>
		</>
	);
}

/** The audio fields of the setup step: source, codec and delay. */
function audioSetupFields(
	info: EncoderSetupInfo,
	attempted: boolean,
): m.Children {
	return (
		<>
			<Field
				label={t("dev.field.audio_source")}
				required={true}
				invalid={attempted && !setupFields.audioSource}
				control={
					<Select target={setupFields} prop="audioSource" required={true}>
						<Options
							pairs={(info.audioSources ?? []).map((a) => [a.id, a.name])}
						/>
					</Select>
				}
			/>
			<Field
				label={t("dev.field.audio_codec")}
				control={
					<Select target={setupFields} prop="audioCodec">
						<Options
							pairs={[
								["aac", "AAC"],
								["opus", "Opus"],
							]}
						/>
					</Select>
				}
			/>
			<Field
				label={t("dev.field.audio_delay")}
				control={
					<Input
						target={setupFields}
						prop="delay"
						{...numberAttrs(-2000, 2000)}
					/>
				}
			/>
		</>
	);
}

/** The output fields of the setup step plus the bitrate-overlay checkbox. */
function outputSetupFields(attempted: boolean): m.Children {
	return (
		<>
			<Field
				label={t("dev.field.stream_host")}
				required={true}
				invalid={attempted && !setupFields.encoderHost}
				control={
					<Input
						target={setupFields}
						prop="encoderHost"
						placeholder="relay"
						required={true}
					/>
				}
			/>
			<Field
				label={t("dev.field.output_port")}
				required={true}
				invalid={attempted && !inRange(setupFields.encoderPort, 1, 65535)}
				control={
					<Input
						target={setupFields}
						prop="encoderPort"
						{...setupPort}
						required={true}
					/>
				}
			/>
			<Field
				label={t("dev.field.srt_latency")}
				required={true}
				invalid={attempted && !inRange(setupFields.latency, 100, 10000)}
				control={
					<Input
						target={setupFields}
						prop="latency"
						{...numberAttrs(100, 10000, undefined, 100)}
						required={true}
					/>
				}
			/>
			<Field
				label={t("dev.field.stream_id")}
				control={
					<Input
						target={setupFields}
						prop="streamid"
						placeholder={t("ui.optional")}
					/>
				}
			/>
			<CheckField
				label={t("dev.field.bitrate_overlay")}
				control={<Checkbox target={setupFields} prop="bitrateOverlay" />}
			/>
		</>
	);
}

const encoderSetupStep: ModuleSetupStep = {
	id: "encoder",
	title: "wtype.encoder",
	subtitle: "setup.step.encoder_sub",
	isValid() {
		return (
			!!setupFields.pipeline &&
			!!setupFields.audioSource &&
			bitratesValid() &&
			inRange(setupFields.latency, 100, 10000) &&
			!!setupFields.encoderHost &&
			inRange(setupFields.encoderPort, 1, 65535)
		);
	},
	render(_role, setupInfo) {
		const info = setupInfo as EncoderSetupInfo;
		const attempted = attemptedSteps.has("encoder");
		const invalidBitrate = attempted && !bitratesValid();
		return (
			<>
				{videoSetupFields(info, attempted, invalidBitrate)}
				{audioSetupFields(info, attempted)}
				{outputSetupFields(attempted)}
			</>
		);
	},
	config() {
		return {
			...setupFields,
			minBitrate: Number(setupFields.minBitrate),
			maxBitrate: Number(setupFields.maxBitrate),
			delay: Number(setupFields.delay),
			encoderPort: Number(setupFields.encoderPort),
			latency: Number(setupFields.latency),
			// The destination the backend stores as the stream target.
			remoteHost: setupFields.encoderHost,
			remotePort: Number(setupFields.encoderPort),
		};
	},
};

export default [encoderSetupStep];
