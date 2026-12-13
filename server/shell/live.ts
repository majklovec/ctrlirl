/* The control server's shared live feed (WS /dashboards/ws): the live device
 * list (devices.snapshot on connect, devices.changed on every state change),
 * the dashboard list (dashboards.snapshot / dashboards.changed) and the
 * channel-widget frames the dashboard pages subscribe to separately. One
 * auto-reconnecting socket per page; pages register the events they need.
 * Handlers are plain subscribers — callers redraw themselves. */

import { RpcClient, socketUrl } from "@ui/services/rpc";
import { getActiveProjectId } from "./project_select";
import type {
    DeviceSummary,
    ServerDashboard,
} from "../../shared/contracts/wire";

/** A `dashboards.changed` event: the dashboard object (create/update) or
 * `{id, deleted: true}` (delete). */
export type DashboardsChanged = ServerDashboard | { id: string; deleted: true };

// Absolute path: the subscribers live under / and /dashboards/, a relative
// "dashboards/ws" would resolve to a different URL on each page.
const rpc = new RpcClient(() =>
    socketUrl(
        "/dashboards/ws" +
            (getActiveProjectId()
                ? `?project=${encodeURIComponent(getActiveProjectId()!)}`
                : ""),
    ),
);

interface Handlers {
    /** Every devices.snapshot / devices.changed push, in server order. */
    devices?: (list: DeviceSummary[]) => void;
    /** The maintained dashboard list, after a snapshot or change. */
    dashboards?: (list: ServerDashboard[]) => void;
    /** Raw dashboards.changed events before/without the maintained list. */
    dashboardsChanged?: (event: DashboardsChanged) => void;
    /** The active project's channel definitions changed (`project.channels`). */
    channels?: (
    	channels: readonly { platform: string; channel: string }[],
    ) => void;
    open?: () => void;
    close?: () => void;
}

const handlers = new Set<Handlers>();
let dashboards: ServerDashboard[] = [];
/** The last widget-hub snapshot: the socket can deliver it before a dashboard
 * page has registered its `onAny` handler (the client connects at module load,
 * the page subscribes at mount) — late subscribers get a copy on registration. */
let widgetSnapshot: unknown = null;
/** The active project's global channel definitions (the `project.channels`
 * frame the feed opens with); replayed to late subscribers like the snapshot. */
let projectChannels: { platform: string; channel: string }[] = [];

const applyDevices = (list: DeviceSummary[]): void => {
    for (const h of handlers) h.devices?.(list);
};

const applyDashboards = (): void => {
    for (const h of handlers) h.dashboards?.([...dashboards]);
};

rpc.on("devices.snapshot", (data) => applyDevices(data as DeviceSummary[]));
rpc.on("devices.changed", (data) => applyDevices(data as DeviceSummary[]));
rpc.on("dashboards.snapshot", (data) => {
    dashboards = (data as { dashboards?: ServerDashboard[] }).dashboards ?? [];
    applyDashboards();
});
rpc.on("dashboards.changed", (data) => {
    const e = data as DashboardsChanged;
    if (e && "deleted" in e && e.deleted)
        dashboards = dashboards.filter((d) => d.id !== e.id);
    else {
        const i = dashboards.findIndex(
            (d) => d.id === (e as ServerDashboard).id,
        );
        dashboards =
            i >= 0
                ? [
                      ...dashboards.slice(0, i),
                      e as ServerDashboard,
                      ...dashboards.slice(i + 1),
                  ]
                : [...dashboards, e as ServerDashboard];
    }
    for (const h of handlers) h.dashboardsChanged?.(e);
    applyDashboards();
});
rpc.on("widget.snapshot", (data) => {
    widgetSnapshot = data;
});
rpc.on("project.channels", (data) => {
    projectChannels =
        (data as { channels?: { platform: string; channel: string }[] })
            .channels ?? [];
    for (const h of handlers) h.channels?.(projectChannels);
});
rpc.on("open", () => {
    for (const h of handlers) h.open?.();
});
rpc.on("close", () => {
    for (const h of handlers) h.close?.();
});

// Rescope the shared feed to the newly selected project: drop the socket so
// the auto-reconnect opens against `/dashboards/ws?project=<new>`, and the
// fresh snapshot replaces the maintained device/dashboard lists.
window.addEventListener("project-changed", () => {
    rpc.reconnect();
});

export const serverLive = {
    /** The raw client: the dashboard pages register their widget frames here. */
    rpc,
    get connected(): boolean {
        return rpc.open;
    },
    get dashboards(): ServerDashboard[] {
        return [...dashboards];
    },
    on(h: Handlers): () => void {
        handlers.add(h);
        return () => handlers.delete(h);
    },
    /** The last `widget.snapshot` payload (null until the server sent one):
     * the socket can deliver it before a dashboard page registers its `onAny`
     * handler, so the page replays it into the widget modules on registration. */
    get widgetSnapshot(): unknown {
        return widgetSnapshot;
    },
    /** The active project's global channel definitions (empty until the feed
     * delivered them). */
    get projectChannels(): readonly { platform: string; channel: string }[] {
        return projectChannels;
    },
};
