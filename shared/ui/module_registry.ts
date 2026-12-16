/**
 * Device frontend registry for cards, summary columns, and device events.
 *
 * Modules are discovered through a build-time generated manifest
 * (`generated/modules.frontend.ts`, emitted by `scripts/gen_modules.ts`): one
 * static import per frontend.tsx inside a modules subdirectory, in sorted path
 * order, default-exporting the array. The browser bundle therefore never uses
 * Glob and every module is statically resolved.
 * Adding a module directory with a `frontend.tsx` default export registers it
 * here — no frontend-registry edits (regeneration happens automatically).
 *
 * Frontend-only file: the server never imports it (it mounts the device store
 * at module init). Kept in shared/ui so the module code stays out of the core import
 * graph.
 */
import m from "mithril";
import MANIFEST from "../../generated/modules.frontend";
import type {
	DeviceSummaryColumn,
	FrontendModule,
	FrontendRegistration,
} from "@shared/contracts/frontend_module";
import type { DeviceSummary, Status } from "@shared/contracts/wire";
import { registerLogWording } from "@shared/log_messages";
import { type DeviceCard, setFrontendEventSink } from "@shared/ui/device/store";

const isRegistration = (mod: unknown): mod is FrontendRegistration =>
	typeof mod === "object" &&
	mod !== null &&
	typeof (mod as FrontendRegistration).id === "string" &&
	typeof (mod as FrontendRegistration).kind === "string";

// The manifest default-exports each module's default export, which is a single
// registration or an array of them (a module can register a device-card plus one
// or more dashboard widgets); flatten to one registration per entry.
export function collectFrontendRegistrations(
	manifest: readonly unknown[],
): FrontendRegistration[] {
	const registrations = manifest.flat().filter(isRegistration);
	for (const reg of registrations) if (reg.log) registerLogWording(reg.log);
	return registrations;
}

export const FRONTS = collectFrontendRegistrations(MANIFEST);

const FRONTEND_MODULES: FrontendModule[] = FRONTS.filter(
	(mod): mod is FrontendModule => mod.kind === "device-card",
);

function frontendModulesForStatus(status: Status): FrontendModule[] {
	return FRONTEND_MODULES.filter((mod) => mod.available?.(status) ?? true);
}

/** Every module-declared device summary column, deduped by id and ordered;
 * `available` filters the set (undefined keeps every definition). */
function collectDeviceSummaryColumns(
	available?: (column: DeviceSummaryColumn) => boolean,
): DeviceSummaryColumn[] {
	const columns = new Map<string, DeviceSummaryColumn>();
	for (const module of FRONTEND_MODULES)
		for (const column of module.deviceSummaryColumns ?? [])
			if ((!available || available(column)) && !columns.has(column.id))
				columns.set(column.id, column);
	return [...columns.values()].sort((left, right) => left.order - right.order);
}

export function deviceSummaryColumnsFor(
	device: DeviceSummary,
): DeviceSummaryColumn[] {
	return collectDeviceSummaryColumns((column) => column.available(device));
}

export function deviceSummaryColumnDefinitions(): DeviceSummaryColumn[] {
	return collectDeviceSummaryColumns();
}

export function moduleCards(status: Status): m.Vnode[] {
	return frontendModulesForStatus(status)
		.sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
		.map((mod) => mod.component(status));
}

// Dispatch a pushed event to every frontend module that handles it.
export function dispatchFrontendEvent(
	event: string,
	data: unknown,
	host?: DeviceCard,
): void {
	for (const mod of FRONTEND_MODULES) mod.handleEvent?.(event, data, host);
}

// Register this dispatcher with the device store. The store is imported from
// module frontends, so it cannot import this registry back (cycle); this is
// the one direction allowed.
setFrontendEventSink(dispatchFrontendEvent);
