/* Connection management of the dashboard pages, split out of
 * dashboard_widgets.tsx: the one shared dashboards websocket (live device
 * list, cross-client sync, channel widgets' frames), the per-device viewer
 * websockets behind the device widgets, and the `dashboards.changed` sink
 * the owning page registers. The device the widgets render lives in
 * dashboard_devices.ts; the widget views in dashboard_widgets.tsx. */
import { apiTry } from "@ui/api_client";
import { createCardHost, type DeviceCard } from "@ui/device/store";
import { RpcClient, socketUrl } from "@ui/services/rpc";
import m from "mithril";
import type { DeviceLink } from "@shared/contracts/frontend_module";
import type {
	DeviceInfo,
	DeviceSummary,
	ServerDashboard,
	ServerDashboardWidget,
	Status,
	WidgetType,
} from "@shared/contracts/wire";
import { serverLive } from "../../../shell/live";
import { getActiveProjectId } from "../../../shell/project_select";
import { applyDeviceList } from "./dashboard_devices";
import {
	destroyDeviceWidget,
	dispatchWidgetFrame,
	fleetWidgetForType,
	fleetWidgetTypes,
	widgetModuleTypes,
} from "./widget_registry";

/** Device-independent widget types — offered once, with no device of their
 * own: the channel widgets (their data is fetched by the control server) and
 * the fleet widgets (their config names the devices they drive). The modules
 * declare their own types; the core routes through the registry. */
const INDEPENDENT: ReadonlySet<WidgetType> = new Set<WidgetType>([
	...widgetModuleTypes(),
	...fleetWidgetTypes(),
] as WidgetType[]);
export const isIndependent = (type: WidgetType): boolean =>
	INDEPENDENT.has(type);

/** Live data for one device, accumulated from its viewer websocket (or a 409). */
interface DeviceLive {
	device?: DeviceInfo;
	status?: Status;
}
interface Connection {
	rpc: RpcClient;
	live: DeviceLive;
	card: DeviceCard;
}

let rpcConn: RpcClient | null = null;
type ProjectChannels = typeof serverLive.projectChannels;
let channels: ProjectChannels = [];
export const dashboardWidgetChannels = (): ProjectChannels => channels;

function applyWidgetChannels(next: ProjectChannels): void {
	channels = next;
	dispatchWidgetFrame("project.channels", { channels });
}

/** One server websocket for the dashboard pages: the live device list,
 * cross-client dashboard sync, and the channel widgets' frames — every frame
 * the core does not own itself is forwarded to the widget modules, which fold
 * the ones they care about into their own per-channel live state. */
function ensureDashboardsConn(): void {
	if (rpcConn) return;
	rpcConn = serverLive.rpc;
	const project = getActiveProjectId();
	let receivedLiveChannels = false;
	// If we have no baseline yet, hold deltas until either transport provides
	// one. Applying a late HTTP snapshot on top of live chat would lose messages.
	let pendingFrames: [string, unknown][] | null =
		serverLive.widgetSnapshot === null ? [] : null;
	rpcConn.onAny((event, data) => {
		// Cross-client sync: the control server broadcasts `dashboards.changed`
		// here whenever any client saves a dashboard; the owning page rebases.
		// Redraw too — widgets whose render reads their config (e.g. the
		// chatters time window) must re-render with the new values at once.
		if (event === "dashboards.changed") {
			onDashboardsChanged(data);
			m.redraw();
			return;
		}
		// Live device list: feeds widget titles / badges without HTTP polling.
		if (event === "devices.snapshot" || event === "devices.changed") {
			applyDeviceList(data as DeviceSummary[]);
			return;
		}
		if (event === "project.channels") {
			receivedLiveChannels = true;
			applyWidgetChannels(serverLive.projectChannels);
		} else if (event === "widget.snapshot") {
			pendingFrames = null;
			dispatchWidgetFrame(event, data);
		} else if (pendingFrames) {
			pendingFrames.push([event, data]);
			return;
		} else {
			dispatchWidgetFrame(event, data);
		}
		m.redraw();
	});
	// The feed socket connects at module load, so the server's `widget.snapshot`
	// can arrive before this handler exists; the chat module's connection badges
	// (fed only by that snapshot until a reconnect frame) would stay stuck
	// offline without the replay.
	if (serverLive.widgetSnapshot !== null)
		dispatchWidgetFrame("widget.snapshot", serverLive.widgetSnapshot);
	// The same replay for the project's channel definitions: the socket delivers
	// `project.channels` right after the handshake, which can happen before this
	// handler exists — the modules that mirror the channel list in their own
	// state (the preview widget's channel picker) would stay empty without it.
	applyWidgetChannels(serverLive.projectChannels);

	void apiTry<{ channels: ProjectChannels; widgets: Record<string, unknown> }>(
		"/api/dashboards/widgets/snapshot",
		{ signal: AbortSignal.timeout(5_000) },
	).then((snapshot) => {
		if (snapshot && project === getActiveProjectId()) {
			if (!receivedLiveChannels) applyWidgetChannels(snapshot.channels);
			if (pendingFrames)
				dispatchWidgetFrame("widget.snapshot", snapshot.widgets);
		}
		// If the pull won (or failed), resume the feed in arrival order. A
		// WebSocket snapshot already includes deltas sent before it.
		const frames = pendingFrames;
		pendingFrames = null;
		for (const [event, data] of frames ?? []) dispatchWidgetFrame(event, data);
		m.redraw();
	});
}

/** Open the dashboards websocket so the page can listen for
 * `dashboards.changed` broadcasts, even when it has no channel widget. */
export function ensureDashboardsWs(): void {
	ensureDashboardsConn();
}

/** A widget's stable key (its id, or type + name for a still-unsaved one). */
export const widgetKey = (w: ServerDashboardWidget): string =>
	w.id || `${w.type}:${w.name}`;

/** The device a widget's data comes from — its own for device-bound widgets;
 * channel widgets are device-independent and don't open a device connection. */
export function effectiveDeviceId(w: ServerDashboardWidget): string {
	return isIndependent(w.type) ? "" : w.deviceId;
}

// ------------------------------------------------------------------- connections

const connections = new Map<string, Connection>();
const activeDeviceWidgets = new Map<string, string>();
/** The dashboard the connections were last synced for (see `pruneConnections`). */
let syncedDash: ServerDashboard | undefined;

/** Open the viewer websocket of one device (no-op when already open). */
export function openConnection(id: string): Connection {
	const existing = connections.get(id);
	if (existing) return existing;
	const live: DeviceLive = {};
	const rpc = new RpcClient(() => socketUrl(`/d/${encodeURIComponent(id)}/ws`));
	const conn: Connection = { rpc, live, card: createCardHost({ rpc }) };
	connections.set(id, conn);
	rpc.on("device", (data) => {
		const info = data as DeviceInfo;
		live.device = info;
		if (!info.online) conn.card.clearEvents();
	});
	rpc.on("status", (data) => {
		live.status = data as Status;
		conn.card.applyStatus(live.status!);
	});
	rpc.onAny((event, data) => {
		if (event !== "status" && event !== "open" && event !== "close")
			conn.card.handleEvent(event, data);
		m.redraw();
	});
	rpc.on("close", () => conn.card.clearEvents());
	// Warm start: pull last snapshots once the socket is open (a 409 means the
	// module is not enabled there). `call` rejects before the socket is OPEN, so
	// this must run from the "open" event — initial connect and every reconnect.
	rpc.on("open", () => {
		conn.card.handleEvent("open", undefined);
		void rpc.call("status").catch(() => undefined);
	});
	return conn;
}

/** The connection of one device, once opened (`openConnection`). */
export const connectionFor = (deviceId: string): Connection | undefined =>
	connections.get(deviceId);

/** The device link a widget module receives: device, its last status and the
 * live card host over the viewer websocket. */
export function deviceLink(device: DeviceSummary): DeviceLink | undefined {
	const conn = connectionFor(device.id);
	if (!conn) return undefined;
	return {
		device,
		status: conn.card.st.status ?? undefined,
		card: conn.card,
		rpc: conn.rpc,
	};
}

/** One viewer websocket per device referenced by the dashboard's widgets. */
export function syncConnectionsFor(dash: ServerDashboard | undefined): void {
	syncedDash = dash;
	const nextWidgets = new Map(
		(dash?.widgets ?? [])
			.filter((w) => !isIndependent(w.type) || fleetWidgetForType(w.type))
			.map((w) => [widgetKey(w), w.type]),
	);
	for (const [id, type] of activeDeviceWidgets)
		if (nextWidgets.get(id) !== type) destroyDeviceWidget(type, id);
	activeDeviceWidgets.clear();
	for (const [id, type] of nextWidgets) activeDeviceWidgets.set(id, type);

	// Device widgets need their own device; fleet widgets every device they name.
	const wanted = new Set(
		(dash?.widgets ?? []).flatMap((w) => [
			effectiveDeviceId(w),
			...(fleetWidgetForType(w.type)?.devicesFor(w) ?? []),
		]),
	);
	for (const [id, conn] of connections) {
		if (!wanted.has(id) || !id) {
			conn.rpc.destroy();
			connections.delete(id);
		}
	}
	for (const id of wanted) if (id) openConnection(id);
	if ((dash?.widgets ?? []).some((w) => isIndependent(w.type)))
		ensureDashboardsConn();
}

/** Drop the connections a fleet widget's editor opened on demand (`connect`)
 * that no saved widget needs — run when the editor closes. */
export const pruneConnections = (): void => syncConnectionsFor(syncedDash);

// ------------------------------------------------------------ cross-client sync

/** Registered by the page owning the grid; called when the server broadcasts
 * a `dashboards.changed` event (this dashboard was saved elsewhere). */
let dashboardChangedSink:
	| ((
			data: {
				id: string;
				widgets: ServerDashboardWidget[];
				version: number;
			} | null,
	  ) => void)
	| null = null;
export function setDashboardChangedSink(
	fn:
		| ((
				data: {
					id: string;
					widgets: ServerDashboardWidget[];
					version: number;
				} | null,
		  ) => void)
		| null,
): void {
	dashboardChangedSink = fn;
}
export function onDashboardsChanged(data: unknown): void {
	dashboardChangedSink?.(
		data as {
			id: string;
			widgets: ServerDashboardWidget[];
			version: number;
		} | null,
	);
}
