/* The dashboard pages' live device list: fetched once per navigation, then
 * kept current by the shared feed's devices.snapshot / devices.changed
 * pushes, which dashboard_connections.ts applies to this list. */
import { apiTry } from "@ui/api_client";
import m from "mithril";
import type { DeviceSummary } from "../../../../shared/contracts/wire";

export const devices: { list: DeviceSummary[] | null } = { list: null };

// One fetch per navigation; afterwards the feed's devices.changed pushes
// keep the list (and the widgets' titles / badges) live.
export async function refreshDevices(): Promise<void> {
	// on failure keep the last known list; connectivity is also visible in the live widgets
	const list = await apiTry<DeviceSummary[]>("/api/devices");
	if (list) applyDeviceList(list);
}

/** Apply a devices.snapshot / devices.changed push to the shared list. */
export function applyDeviceList(list: DeviceSummary[]): void {
	devices.list = list;
	m.redraw();
}

export const deviceById = (deviceId: string): DeviceSummary | undefined =>
	devices.list?.find((d) => d.id === deviceId);

export const deviceLabel = (d: DeviceSummary): string => d.hostname || d.id;
