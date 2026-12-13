/*
 * The device list: each project's devices as the list page shows them, and
 * the `devices.changed` feed that re-publishes a project's list when it
 * changes.
 */
import type { DeviceSummary } from "../../../../shared/contracts/wire";
import { devicesTopic, event, type Publish } from "../../../core/runtime";
import { type Device, deviceInfo, projectOf } from "./device";

// The per-device push cadence (2 s stats × N devices + 30 s status) would
// flood the dashboard feed with a full-list re-broadcast even when nothing
// visible changed — so the list is throttled: at most once per tick (2 s),
// and only when a visible summary field changed (timestamps excluded —
// they are refreshed by the slow pass below).
const LIST_TICK_MS = 2_000;
export const LIST_SLOW_PASS_MS = 30_000;
const VOLATILE_KEYS = new Set<PropertyKey>(["lastSeen", "statusAt"]);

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

/** JSON of the summary without the per-push volatile timestamps. */
const stableFingerprint = (list: DeviceSummary[]): string =>
	JSON.stringify(
		list.map((d) =>
			Object.fromEntries(
				Object.entries(d).filter(([k]) => !VOLATILE_KEYS.has(k)),
			),
		),
	);

interface ProjectList {
	list: DeviceSummary[];
	fingerprint: string;
}

export function createDeviceListFeed(
	devices: ReadonlyMap<string, Device>,
	publish: Publish,
) {
	// Per-project fingerprints: a change to project A's devices must not
	// re-kick project B's (unchanged) list feed.
	const listFingerprints = new Map<string, string>();
	let lastListsFingerprint = "";
	let listPublishedAt = 0;

	/** Device list scoped to one user's assignments. */
	function summaries(project: string): DeviceSummary[] {
		return [...devices.values()]
			.filter((d) => projectOf(d) === project)
			.map(deviceSummary)
			.sort(listOrder);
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

	return {
		summaries,

		/** Publish every list that changed, whatever the throttle says. */
		publishNow: (): void => publishLists(currentLists()),

		/** Re-broadcast the per-project lists to the live-feed subscribers; each
		 * is identical to what the pages fetch from /api/devices. Throttled to at
		 * most one broadcast per tick and skipped when nothing visible changed —
		 * except structural events (connect / disconnect / identity), which pass
		 * immediate. */
		publish(immediate = false): void {
			const now = Date.now();
			if (!immediate && now - listPublishedAt < LIST_TICK_MS) return;
			const lists = currentLists();
			if (immediate || listsFingerprint(lists) !== lastListsFingerprint)
				publishLists(lists);
		},
	};
}
