import type {
	DeviceInfo,
	DeviceSummary,
	Status,
} from "../../../../shared/contracts/wire";
import { text } from "../../../../shared/http";
import { isLanguage, type Language, translate } from "../../../../shared/i18n";
import {
	LOG_MAX,
	type LogEntry,
	type LogEvent,
	type LogLevel,
} from "../../../../shared/log_messages";
import {
	dashboardActionsFor,
	isRegisteredRole,
} from "../../../../shared/registry";
import { parseJsonObject, textOf } from "../../../../shared/util";
import { COLOR_RE, type Role } from "../../../../shared/validate";
import { serverMetrics } from "../../../core/metrics";
import {
	devicesTopic,
	event,
	ID_RE,
	LOCAL_PROJECT_ID,
	type Publish,
	type Socket,
	viewersTopic,
	type WsData,
} from "../../../core/runtime";
import { logger } from "../../../logger";

const STALE_DEVICE_MS = 5 * 60 * 1000;
const PRUNE_INTERVAL_MS = 30 * 1000;
// Default forward timeout for a request relayed to a device. A flapping device
// link loses forwarded requests; fail before the client's 30 s default so the
// page surfaces the error and retries promptly.
const REQUEST_TIMEOUT_MS = 20_000;
// A caller (e.g. a 3GPP network scan, whose worst case is ~12 min) may ask the
// proxy to wait longer by carrying a `timeoutMs` on the request. Cap it at the
// 15 min the frontend budgets so the proxy never cuts a call off before the
// client would, while a single slow call still cannot pin a slot indefinitely.
const MAX_REQUEST_TIMEOUT_MS = 15 * 60 * 1000;

interface Device {
	/** Stable uuid; the key of this entry. Hostnames change, so the id does not */
	id: string;
	/** Project this device is assigned to (derived from the connect token) */
	project?: string;
	hostname?: string; // display name, from the device's hello
	color?: string; // the device's header color, from the device's hello
	language?: Language; // UI language, from the device's hello
	role?: Role; // device type, from the upgrade header / hello / status
	version?: string; // app build stamp, from the device's hello (absent on pre-version builds)
	ws: Socket | null;
	address?: string;
	connectedAt?: number;
	lastSeen?: number;
	statusMsg?: string; // last serialized status event, replayed to new viewers
	/** Last retained module frame per event (`retain: true`), replayed to new viewers */
	retained: Map<string, string>;
	/** Device-list summary fields carried by module frames (`summary`), per module, live only */
	liveSummary: Map<string, Record<string, unknown>>;
	status?: Status;
	statusAt?: number;
	log: LogEntry[]; // the device's own event log, as last pushed
	serverLog: LogEntry[]; // online / offline entries added here
}

/** The project a device belongs to; one that never named a project is local. */
const projectOf = (d: Device): string => d.project ?? LOCAL_PROJECT_ID;

interface Pending {
	deviceId: string;
	viewer: Socket;
	clientId: unknown;
	method: string;
	timer: ReturnType<typeof setTimeout>;
}

export function createDevices({
	publish,
	projectForToken,
	onMetricsReport,
}: {
	publish: Publish;
	projectForToken: (token: string | null) => string | null;
	/**
	 * Sink for `metrics.report` frames (the page wires it to the metrics
	 * store + rejection counter). Absent = metrics reports are dropped
	 * silently (`--no-auth` dev servers without the store).
	 */
	onMetricsReport?: (
		msg: Record<string, unknown>,
		deviceId: string,
		project: string,
	) => void;
}) {
	const devices = new Map<string, Device>();
	const pending = new Map<number, Pending>();
	let nextRequestId = 1;
	let nextServerLogId = 1;

	const newDevice = (id: string): Device => ({
		id,
		ws: null,
		retained: new Map(),
		liveSummary: new Map(),
		log: [],
		serverLog: [],
	});

	const deviceFor = (id: string): Device => {
		let d = devices.get(id);
		if (!d) devices.set(id, (d = newDevice(id)));
		return d;
	};

	const deviceInfo = (d: Device): DeviceInfo => ({
		id: d.id,
		hostname: d.hostname,
		color: d.color,
		language: d.language,
		role: d.role,
		version: d.version,
		online: d.ws !== null,
		connectedAt: d.connectedAt,
		lastSeen: d.lastSeen,
		address: d.address,
	});

	const deviceEvent = (d: Device) => event("device", deviceInfo(d));
	const logEvent = (data: LogEvent) => event("log", data);
	const publishToDevice = (d: Device, msg: string) =>
		publish(viewersTopic(d.id), msg);

	const logHistory = (d: Device) =>
		logEvent({
			reset: true,
			entries: [...d.log, ...d.serverLog]
				.sort((a, b) => a.at - b.at)
				.slice(-LOG_MAX),
		});

	/** Keep the newest LOG_MAX entries. */
	const trimLog = (log: LogEntry[]) =>
		log.splice(0, Math.max(0, log.length - LOG_MAX));

	function addServerLog(d: Device, level: LogLevel, message: string): void {
		const entry: LogEntry = {
			id: nextServerLogId++,
			origin: "server",
			at: Date.now(),
			level,
			section: "Device",
			message,
		};
		d.serverLog.push(entry);
		trimLog(d.serverLog);
		publishToDevice(d, logEvent({ entries: [entry] }));
	}

	/** Apply a device `log` event to the cache; returns the message to forward to viewers. */
	function updateDeviceLog(
		d: Device,
		data: LogEvent | undefined,
		raw: string,
	): string | null {
		if (!data || !Array.isArray(data.entries)) return null;
		if (data.reset) {
			d.log = data.entries.slice(-LOG_MAX);
			if (data.cleared) d.serverLog = [];
			if (data.cleared)
				return logEvent({ reset: true, cleared: true, entries: [] });
			return logHistory(d);
		}
		for (const e of data.entries) {
			const i = d.log.findIndex((x) => x.id === e.id);
			if (i >= 0) d.log[i] = e;
			else d.log.push(e);
		}
		trimLog(d.log);
		return raw;
	}

	const errorResponse = (
		id: unknown,
		method: string,
		error: string,
		code: number,
	) =>
		JSON.stringify({
			type: "response",
			id,
			method,
			ok: false,
			error,
			code,
		});

	function sendToViewer(viewer: Socket, msg: string): void {
		if (viewer.readyState === WebSocket.OPEN) viewer.send(msg);
	}

	function failPending(
		predicate: (p: Pending) => boolean,
		error: string,
		code: number,
		notify = true,
	): void {
		for (const [sid, p] of pending) {
			if (!predicate(p)) continue;
			clearTimeout(p.timer);
			pending.delete(sid);
			if (notify)
				sendToViewer(
					p.viewer,
					errorResponse(p.clientId, p.method, error, code),
				);
		}
	}

	function forwardRequest(
		device: Device,
		deviceSocket: Socket,
		viewer: Socket,
		clientId: unknown,
		method: string,
		params: unknown,
		/** How long to wait for the device to answer. Defaults to the 20 s
		 * flapping-link guard; a long-running call (e.g. a 3GPP scan) may carry
		 * a larger `timeoutMs` on the request. */
		timeoutMs?: number,
	): void {
		const timeout =
			typeof timeoutMs === "number" &&
			Number.isFinite(timeoutMs) &&
			timeoutMs > 0
				? Math.min(timeoutMs, MAX_REQUEST_TIMEOUT_MS)
				: REQUEST_TIMEOUT_MS;
		const sid = nextRequestId++;
		const timer = setTimeout(() => {
			pending.delete(sid);
			sendToViewer(
				viewer,
				errorResponse(clientId, method, "device did not respond", 504),
			);
		}, timeout);
		pending.set(sid, {
			deviceId: device.id,
			viewer,
			clientId,
			method,
			timer,
		});
		deviceSocket.send(JSON.stringify({ id: sid, method, params }));
	}

	/** Apply the device's self-reported parameters (hello / status); returns whether any changed. */
	function updateDevice(
		d: Device,
		fields: Partial<
			Pick<Device, "role" | "hostname" | "color" | "language" | "version">
		>,
	): boolean {
		let changed = false;
		for (const [key, value] of Object.entries(fields) as [
			keyof typeof fields,
			string | undefined,
		][]) {
			if (value === undefined || d[key] === value) continue;
			(d as unknown as Record<string, string>)[key] = value;
			changed = true;
		}
		return changed;
	}

	/** The device's answer to a request the server forwarded: back to the
	 * viewer (or device) that asked, under the id it used. */
	function onDeviceResponse(
		d: Device,
		msg: Record<string, unknown> & { id: number },
	): void {
		const p = pending.get(msg.id);
		if (!p || p.deviceId !== d.id) return;
		clearTimeout(p.timer);
		pending.delete(msg.id);
		if (p.method === "log.clear" && msg.ok === true) {
			d.log = [];
			d.serverLog = [];
			publishToDevice(d, logEvent({ reset: true, cleared: true, entries: [] }));
		}
		sendToViewer(p.viewer, JSON.stringify({ ...msg, id: p.clientId }));
	}

	/**
	 * Cache a `status` event (with the dashboard actions merged in) and
	 * return the frame to forward. A status that changes the device's role is
	 * structural: the device event and the list go out at once instead, and
	 * `null` is returned — that status frame is not forwarded.
	 */
	function onDeviceStatus(
		d: Device,
		msg: Record<string, unknown>,
	): string | null {
		const status = msg.data as Status;
		// The Buttons widget's catalogue rides on the cached status: the
		// actions of every module enabled on the device, from the
		// registrations (the device itself does not know the dashboard).
		if (status && typeof status === "object")
			status.actions = dashboardActionsFor(status);
		d.status = status;
		d.statusMsg = JSON.stringify({ ...msg, data: status });
		d.statusAt = Date.now();
		const role = d.status?.role;
		if (updateDevice(d, { role: isRegisteredRole(role) ? role : undefined })) {
			publishToDevice(d, deviceEvent(d));
			publishDeviceList(true);
			return null;
		}
		publishDeviceList();
		return d.statusMsg;
	}

	/** A device event: cached where the registry keeps state (status, log,
	 * retained frames, list summaries), then forwarded to the viewers. */
	function onDeviceEvent(
		d: Device,
		msg: Record<string, unknown>,
		text: string,
	): void {
		if (msg.event === "log") {
			const forward = updateDeviceLog(
				d,
				msg.data as LogEvent | undefined,
				text,
			);
			if (forward) publishToDevice(d, forward);
			return;
		}
		let forward: string | null = text;
		if (msg.event === "status") {
			forward = onDeviceStatus(d, msg);
			if (forward === null) return;
		}
		if (typeof msg.event === "string") {
			if (msg.retain === true) d.retained.set(msg.event, forward);
			const summary = msg.summary;
			if (summary && typeof summary === "object") {
				d.liveSummary.set(
					String(msg.module ?? ""),
					summary as Record<string, unknown>,
				);
				publishDeviceList();
			}
		}
		publishToDevice(d, forward);
	}

	/** The per-uuid parameters the device reports about itself; a color change
	 * re-themes the list dot, a hostname change the display name. */
	function onDeviceHello(d: Device, msg: Record<string, unknown>): void {
		if (msg.id !== d.id)
			logger.warn(
				{ deviceId: d.id, announced: String(msg.id) },
				"hello announced a different id — ignored",
			);
		const changed = updateDevice(d, {
			role: isRegisteredRole(msg.role) ? msg.role : undefined,
			hostname:
				typeof msg.hostname === "string" && msg.hostname !== ""
					? msg.hostname
					: undefined,
			color:
				typeof msg.color === "string" && COLOR_RE.test(msg.color)
					? msg.color
					: undefined,
			language: isLanguage(msg.language) ? msg.language : undefined,
			// Absent on builds that predate version reporting — stays undefined, which the UI flags as "old app"
			version:
				typeof msg.version === "string" && msg.version !== ""
					? msg.version
					: undefined,
		});
		if (changed) {
			publishToDevice(d, deviceEvent(d));
			publishDeviceList(true);
		}
	}

	function onDeviceMessage(d: Device, raw: unknown): void {
		d.lastSeen = Date.now();
		const text = textOf(raw);
		const msg = parseJsonObject(text);
		if (!msg) return;

		// Metrics snapshots go to the store, not the viewer feed. Validation
		// and limits live in the store.
		if (msg.type === "metrics.report")
			onMetricsReport?.(msg, d.id, projectOf(d));
		else if (msg.type === "response" && typeof msg.id === "number")
			onDeviceResponse(d, msg as typeof msg & { id: number });
		else if (msg.type === "request") onDeviceRequest(d, msg);
		else if (msg.type === "event") onDeviceEvent(d, msg, text);
		else if (msg.type === "hello") onDeviceHello(d, msg);
	}

	/** Device-initiated request: `devices.list` is answered by the server itself
	 * (the registry); anything else with a `target` is forwarded to that device
	 * like a viewer request, and the response travels back over the origin's socket. */
	function onDeviceRequest(origin: Device, msg: Record<string, unknown>): void {
		const id = msg.id;
		if (typeof id !== "number") return;
		const method = typeof msg.method === "string" ? msg.method : "";
		if (!method) return;
		const respond = (payload: string): void => {
			const ws = origin.ws;
			if (ws && ws.readyState === WebSocket.OPEN) ws.send(payload);
		};

		if (method === "devices.list") {
			// Devices only see their own user's assignments
			respond(
				JSON.stringify({
					type: "response",
					id,
					method,
					ok: true,
					result: summaries(projectOf(origin)),
				}),
			);
			return;
		}

		const targetId = typeof msg.target === "string" ? msg.target : "";
		const target = targetId ? devices.get(targetId) : undefined;
		if (!target?.ws) {
			respond(errorResponse(id, method, "device offline", 503));
			return;
		}

		const originWs = origin.ws;
		if (!originWs) {
			respond(errorResponse(id, method, "device offline", 503));
			return;
		}
		const params =
			msg.params && typeof msg.params === "object" && !Array.isArray(msg.params)
				? msg.params
				: {};
		forwardRequest(target, target.ws, originWs, id, method, params);
	}

	function onViewerMessage(
		ws: Socket,
		deviceId: string,
		_user: string,
		raw: unknown,
	): void {
		const msg = parseJsonObject(textOf(raw));
		if (!msg) {
			ws.send(errorResponse(null, "", "Invalid JSON object", 400));
			return;
		}
		const clientId = msg.id ?? null;
		const method = typeof msg.method === "string" ? msg.method : "";
		if (!method) {
			ws.send(errorResponse(clientId, method, "method is required", 400));
			return;
		}
		const d = devices.get(deviceId);
		if (!d?.ws) {
			ws.send(errorResponse(clientId, method, "device offline", 503));
			return;
		}

		const timeoutMs =
			typeof msg.timeoutMs === "number" ? msg.timeoutMs : undefined;
		forwardRequest(d, d.ws, ws, clientId, method, msg.params, timeoutMs);
	}

	const deviceSummary = (d: Device): DeviceSummary => ({
		...deviceInfo(d),
		statusAt: d.statusAt,
		modules: d.status?.modules,
		// Module-contributed summary fields: from the status (`summary`) and
		// from live module frames (`summary` on the frame)
		...(d.status?.summary ?? {}),
		...Object.assign({}, ...d.liveSummary.values()),
	});

	/** The list order: online devices first, then by id. */
	const listOrder = (a: DeviceSummary, b: DeviceSummary): number =>
		Number(b.online) - Number(a.online) || a.id.localeCompare(b.id);

	/** Device list scoped to one user's assignments. */
	function summaries(project: string): DeviceSummary[] {
		return [...devices.values()]
			.filter((d) => projectOf(d) === project)
			.map(deviceSummary)
			.sort(listOrder);
	}

	// The per-device push cadence (2 s stats × N devices + 30 s status) would
	// flood the dashboard feed with a full-list re-broadcast even when nothing
	// visible changed — so the list is throttled: at most once per tick (2 s),
	// and only when a visible summary field changed (timestamps excluded —
	// they are refreshed by the slow pass below).
	const LIST_TICK_MS = 2_000;
	const LIST_SLOW_PASS_MS = 30_000;
	const VOLATILE_KEYS = new Set<PropertyKey>(["lastSeen", "statusAt"]);
	/** JSON of the summary without the per-push volatile timestamps. */
	const stableFingerprint = (list: DeviceSummary[]): string =>
		JSON.stringify(
			list.map((d) =>
				Object.fromEntries(
					Object.entries(d).filter(([k]) => !VOLATILE_KEYS.has(k)),
				),
			),
		);

	// Per-project fingerprints: a change to project A's devices must not
	// re-kick project B's (unchanged) list feed.
	const listFingerprints = new Map<string, string>();
	let lastListsFingerprint = "";
	let listPublishedAt = 0;

	interface ProjectList {
		list: DeviceSummary[];
		fingerprint: string;
	}

	/** Every project's current list with its fingerprint, from one pass over
	 * the devices; the projects are in the order their first device is in. */
	function currentLists(): Map<string, ProjectList> {
		const byProject = Map.groupBy(devices.values(), projectOf);
		const lists = new Map<string, ProjectList>();
		for (const [project, members] of byProject) {
			const list = members.map(deviceSummary).sort(listOrder);
			lists.set(project, { list, fingerprint: stableFingerprint(list) });
		}
		return lists;
	}

	/** One stable fingerprint over every project's list. */
	const listsFingerprint = (lists: Map<string, ProjectList>): string =>
		[...lists.keys()]
			.sort()
			.map((project) => `${project}:${lists.get(project)?.fingerprint}`)
			.join("|");

	/** Publish the lists that differ from what their project last heard. */
	function publishLists(lists: Map<string, ProjectList>): void {
		listPublishedAt = Date.now();
		lastListsFingerprint = listsFingerprint(lists);
		// Publish per project so each client only hears about its own devices.
		for (const [project, { list, fingerprint }] of lists) {
			if (listFingerprints.get(project) === fingerprint) continue;
			listFingerprints.set(project, fingerprint);
			publish(devicesTopic(project), event("devices.changed", list));
		}
	}

	const publishDeviceListNow = (): void => publishLists(currentLists());

	/** Re-broadcast the per-project lists to the live-feed subscribers; each
	 * is identical to what the pages fetch from /api/devices. Throttled to at
	 * most one broadcast per tick and skipped when nothing visible changed —
	 * except structural events (connect / disconnect / identity), which pass
	 * immediate. */
	function publishDeviceList(immediate = false): void {
		const now = Date.now();
		if (!immediate && now - listPublishedAt < LIST_TICK_MS) return;
		const lists = currentLists();
		if (immediate || listsFingerprint(lists) !== lastListsFingerprint)
			publishLists(lists);
	}

	/** Device connection (`/device`): authenticate and describe the socket context. */
	function deviceConnection(
		req: Request,
		url: URL,
		address: string,
	): WsData | Response {
		const id =
			req.headers.get("x-device-id") ?? url.searchParams.get("id") ?? "";
		const token =
			req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1] ?? "";
		if (!ID_RE.test(id)) return text("Missing or invalid x-device-id", 400);
		// The connect token assigns the device to the presenting project
		const project = projectForToken(token);
		if (!project) {
			logger.warn(
				{ deviceId: id, address: address || "?" },
				"Rejected: bad token",
			);
			return text("Unauthorized", 401);
		}
		const existing = devices.get(id);
		if (existing && projectOf(existing) !== project) {
			logger.warn(
				{ deviceId: id, address: address || "?" },
				"Rejected: assigned to a different project",
			);
			return text("Forbidden", 403);
		}
		const role = req.headers.get("x-device-role");
		return {
			kind: "device",
			id,
			address,
			project,
			role: isRegisteredRole(role) ? role : undefined,
		};
	}

	function open(ws: Socket): void {
		const { data } = ws;
		if (data.kind === "dashboards") return;
		serverMetrics()?.wsConnections.inc(1, { kind: data.kind });
		if (data.kind === "device") {
			const d = deviceFor(data.id);
			if (d.ws) d.ws.close(4001, "replaced by a new connection");
			d.ws = ws;
			d.address = data.address;
			d.project = data.project;
			d.role = data.role ?? d.role;
			d.connectedAt = d.lastSeen = Date.now();
			logger.info({ deviceId: d.id, address: data.address }, "Connected");
			publishToDevice(d, deviceEvent(d));
			addServerLog(
				d,
				"info",
				translate(d.language, "srv.online", {
					address: data.address,
				}),
			);
			publishDeviceList(true);
			return;
		}
		// Viewers of never-seen devices must not grow the registry
		const d = devices.get(data.id) ?? newDevice(data.id);
		ws.subscribe(viewersTopic(d.id));
		ws.send(deviceEvent(d));
		ws.send(logHistory(d));
		if (d.statusMsg) ws.send(d.statusMsg);
		for (const frame of d.retained.values()) ws.send(frame);
	}

	function message(ws: Socket, raw: unknown): void {
		const { data } = ws;
		if (data.kind === "dashboards") return;
		if (data.kind === "viewer")
			return onViewerMessage(ws, data.id, data.user, raw);
		const d = devices.get(data.id);
		if (d && d.ws === ws) onDeviceMessage(d, raw);
	}

	function close(ws: Socket, code: number, reason: string): void {
		const { data } = ws;
		if (data.kind === "dashboards") return;
		serverMetrics()?.wsConnections.dec(1, { kind: data.kind });
		if (data.kind === "viewer") {
			failPending((p) => p.viewer === ws, "", 0, false);
			return;
		}
		const d = devices.get(data.id);
		if (!d || d.ws !== ws) return; // an older, replaced connection
		d.ws = null;
		d.retained.clear(); // live telemetry; viewers clear it on the offline device event
		d.liveSummary.clear();
		const why = `${code}${reason ? `: ${reason}` : ""}`;
		logger.info({ deviceId: d.id, reason: why }, "Disconnected");
		failPending((p) => p.deviceId === d.id, "device disconnected", 503);
		publishToDevice(d, deviceEvent(d));
		addServerLog(
			d,
			"warn",
			translate(d.language, "srv.offline", { reason: why }),
		);
		publishDeviceList(true);
	}

	function startMaintenance(): void {
		// A slow pass keeps the volatile time columns accurate while devices idle.
		setInterval(publishDeviceListNow, LIST_SLOW_PASS_MS);

		// A device entry is dropped once it has been silent for this long.
		setInterval(() => {
			const now = Date.now();
			for (const d of [...devices.values()]) {
				const seen = d.lastSeen ?? d.connectedAt ?? 0; // never-heard-from phantoms use epoch 0
				if (now - seen <= STALE_DEVICE_MS) continue;
				d.ws?.close(4000, "removed after inactivity");
				devices.delete(d.id);
				failPending((p) => p.deviceId === d.id, "device disconnected", 503);
				publishToDevice(d, deviceEvent(d));
				publishDeviceList(true);
				logger.info(
					{ deviceId: d.id, staleAfterMs: STALE_DEVICE_MS },
					"Removed: no heartbeat",
				);
			}
		}, PRUNE_INTERVAL_MS);
	}

	/** The device, when it belongs to the project. */
	const deviceIn = (project: string, id: string): Device | undefined => {
		const d = devices.get(id);
		return d && projectOf(d) === project ? d : undefined;
	};

	return {
		getDevice: (id: string) => devices.get(id),
		deviceIn,
		ownsDevice: (id: string, project: string): boolean =>
			deviceIn(project, id) !== undefined,
		summaries,
		deviceConnection,
		open,
		message,
		close,
		startMaintenance,
	};
}
