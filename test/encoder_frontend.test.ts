import { afterAll, expect, test } from "bun:test";
import assert from "node:assert/strict";
import { Window } from "happy-dom";
import type {
	EncoderDeviceSummary,
	EncoderStatus,
} from "../client/modules/encoder/types";
import type { DeviceCard } from "../shared/ui/device/store";

const window = new Window({ url: "http://localhost" });
const globals = globalThis as Record<string, unknown>;
const previousDocument = globals.document;
const previousWindow = globals.window;
const previousEvent = globals.Event;
globals.document = window.document;
globals.window = window;
globals.Event = window.Event;

const { default: m } = await import("mithril");
const { default: encoderModule, encoderCardBody } = await import(
	"../client/modules/encoder/frontend"
);

afterAll(async () => {
	globals.document = previousDocument;
	globals.window = previousWindow;
	globals.Event = previousEvent;
	await window.happyDOM.abort();
});

test("encoder card restores, selects and submits native output transport", () => {
	const status: EncoderStatus = {
		role: "encoder",
		setupRequired: false,
		modules: {},
		state: {
			autostart: false,
			encoder: {
				running: false,
				config: {
					sink: "srt",
					pipeline: "audio_only",
					host: "destination.example",
					port: "9000",
					minBitrate: 500,
					maxBitrate: 5000,
					latency: 2000,
					delay: 0,
				},
			},
			srtla: { running: false },
		},
		srtlaControl: { supported: false, connected: false },
		audioSources: [],
		ceracoder: null,
	};
	const requests: { method: string; sink: unknown }[] = [];
	const host: DeviceCard = {
		st: { status, events: new Map() },
		busy: new Set(),
		pending: () => false,
		act: async () => undefined,
		press: (_id, method, params) =>
			requests.push({ method, sink: params?.sink }),
		applyStatus() {},
		handleEvent() {},
		clearEvents() {},
		provideCapability() {},
		getCapability: () => undefined,
	};
	encoderModule.handleEvent?.("status", status, host);
	const root = document.createElement("div");
	const render = () => m.render(root, encoderCardBody(host, status));
	render();
	const select = root.querySelector<HTMLSelectElement>('select[name="sink"]');
	assert.ok(select);
	const form = root.querySelector("form");
	assert.ok(form);
	expect(select.value).toBe("srt");
	expect([...select.options].map((option) => option.value)).toEqual([
		"srt",
		"srtla",
	]);
	expect(root.textContent).not.toContain("Enhanced");

	select.value = "srtla";
	select.dispatchEvent(new Event("change", { bubbles: true }));
	encoderModule.handleEvent?.("status", status, host);
	render();
	expect(select.value).toBe("srtla");
	expect(root.querySelector('option[value="enhanced"]')).not.toBeNull();
	form.dispatchEvent(new Event("submit", { bubbles: true }));
	expect(requests).toEqual([{ method: "stream.start", sink: "srtla" }]);

	select.value = "srt";
	select.dispatchEvent(new Event("change", { bubbles: true }));
	render();
	expect(root.querySelector('option[value="enhanced"]')).toBeNull();
	form.dispatchEvent(new Event("submit", { bubbles: true }));
	expect(requests.at(-1)).toEqual({ method: "stream.start", sink: "srt" });

	status.state.encoder.running = true;
	render();
	expect(select.disabled).toBe(true);

	status.encoderVersion = "1.7.1";
	render();
	expect(root.textContent).toContain("v1.7.1");
	delete status.encoderVersion;
	render();
	expect(root.textContent).not.toContain("v1.7.1");

	const streamColumn = encoderModule.deviceSummaryColumns?.find(
		(column) => column.id === "stream",
	);
	const bitrateColumn = encoderModule.deviceSummaryColumns?.find(
		(column) => column.id === "bitrate",
	);
	assert.ok(streamColumn && bitrateColumn);
	const device: EncoderDeviceSummary = {
		id: "test",
		online: true,
		role: "encoder",
		encoder: status.state.encoder,
		activeLinks: 0,
		bitrate: 125000,
		maxBitrate: 5000,
	};
	m.render(root, streamColumn.cell(device));
	expect(root.querySelector(".badge.on")).not.toBeNull();
	m.render(root, bitrateColumn.cell(device));
	const directBitrate = root.textContent;
	assert.ok(status.state.encoder.config);
	status.state.encoder.config.sink = "srtla";
	m.render(root, streamColumn.cell(device));
	expect(root.querySelector(".badge.warn")).not.toBeNull();
	m.render(root, bitrateColumn.cell(device));
	expect(root.textContent).not.toBe(directBitrate);
	m.render(root, []);
});
