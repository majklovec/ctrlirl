/*
 * One device as the registry knows it: what it reported about itself, its
 * socket while it is connected, and the frames kept for new viewers.
 */
import type { DeviceInfo, Status } from "../../../../shared/contracts/wire";
import type { Language } from "../../../../shared/i18n";
import type { LogEntry } from "../../../../shared/log_messages";
import type { Role } from "../../../../shared/validate";
import { LOCAL_PROJECT_ID, type Socket } from "../../../core/runtime";

export interface Device {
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

export const newDevice = (id: string): Device => ({
	id,
	ws: null,
	retained: new Map(),
	liveSummary: new Map(),
	log: [],
	serverLog: [],
});

/** The project a device belongs to; one that never named a project is local. */
export const projectOf = (d: Device): string => d.project ?? LOCAL_PROJECT_ID;

/** What a device's viewers and the list are told about it. */
export const deviceInfo = (d: Device): DeviceInfo => ({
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
