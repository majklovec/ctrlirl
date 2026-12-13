/*
 * What the dashboard editor sends, parsed: the accent colour and the widget
 * list. A value that cannot be accepted is refused with an `ApiError`
 * naming the reason.
 */
import { randomUUID } from "node:crypto";
import type {
	ServerDashboardWidget,
	Status,
	WidgetConfigField,
} from "../../../../shared/contracts/wire";
import { configFieldName } from "../../../../shared/contracts/wire";
import { ApiError, checkColor } from "../../../../shared/params";
import {
	deviceWidgetConfigFields,
	isChannelWidgetType,
	isFleetWidgetType,
	validateDeviceWidgetConfig,
	WIDGET_SIZES,
	widgetConfigFields,
} from "../../../../shared/registry";

/** The width of the dashboard grid. */
export const DASH_COLUMNS = 12;

/** What the parser asks about the devices a widget binds to. */
export interface WidgetDevices {
	ownsDevice: (id: string, project: string) => boolean;
	/** `true` when the device exists (owned or not), `false`/`null` when it no
	 * longer exists at all. Lets a save keep widgets bound to pruned devices
	 * (they simply cannot connect) instead of rejecting the whole dashboard. */
	deviceExists?: (id: string) => boolean | null | undefined;
	/** The device's last cached status (undefined before it reported one);
	 * device widgets with a config validate against it (e.g. the Buttons
	 * widget checks its action keys against `status.actions`). */
	deviceStatus?: (id: string) => Status | undefined;
}

/** Parse the string-valued config of a widget against its module's declared fields. */
function parseConfig(
	raw: unknown,
	fields: readonly WidgetConfigField[],
): Record<string, string> {
	const cfg = (raw && typeof raw === "object" ? raw : {}) as Record<
		string,
		unknown
	>;
	const fieldNames = fields.map(configFieldName);
	const config: Record<string, string> = {};
	for (const name of fieldNames) {
		const v = cfg[name];
		if (v !== undefined) {
			if (typeof v !== "string")
				throw new ApiError(`config.${name} must be a string`);
			config[name] = v.trim();
		} else config[name] = "";
	}
	for (const key of Object.keys(cfg)) {
		if (!fieldNames.includes(key))
			throw new ApiError(`Unknown config field: ${key}`);
	}
	return config;
}

/** Parse a dashboard's optional accent color (a validated hex string, or
 * `undefined` when absent/empty). */
export function parseColor(raw: unknown): string | undefined {
	if (raw === undefined || raw === null || raw === "") return undefined;
	if (typeof raw !== "string") throw new ApiError("color must be a string");
	return checkColor(raw);
}

/** Read `{x, y, w, h}` from an inbound widget payload (missing fields fall back to the type default). */
function parseGrid(
	item: Record<string, unknown>,
	type: string,
): { x: number; y: number; w: number; h: number } {
	// Widget types and their default sizes come from the module registrations
	const size = WIDGET_SIZES.get(type) ?? { w: 4, h: 4 };
	const toInt = (v: unknown, fallback: number, name: string) => {
		const n = v === undefined ? fallback : Number(v);
		if (!Number.isInteger(n)) throw new ApiError(`${name} must be an integer`);
		return n;
	};
	const w = toInt(item.w, size.w, "w");
	const x = toInt(item.x, 0, "x");
	const y = toInt(item.y, 0, "y");
	const h = toInt(item.h, size.h, "h");
	if (x < 0 || y < 0 || w < 1 || h < 1)
		throw new ApiError("Widget position/size must be positive");
	if (x + w > DASH_COLUMNS) throw new ApiError("Widget extends past the grid");
	return { x, y, w, h };
}

/**
 * Parse the widget list of a dashboard of `project`. `strict` is the create
 * path; a save passes `false` so a widget bound to a device that no longer
 * exists is kept.
 */
export function parseWidgets(
	raw: unknown,
	project: string,
	devices: WidgetDevices,
	strict = true,
): ServerDashboardWidget[] {
	const { ownsDevice, deviceExists, deviceStatus } = devices;
	if (!Array.isArray(raw)) throw new ApiError("widgets is required");
	return raw.map((w) => {
		const item = (w && typeof w === "object" ? w : {}) as Record<
			string,
			unknown
		>;
		const type = item.type;
		if (typeof type !== "string" || !WIDGET_SIZES.has(type))
			throw new ApiError(`Unknown widget type: ${String(type)}`);
		const independent = isChannelWidgetType(type);
		const deviceId = item.deviceId;
		if (deviceId !== undefined && typeof deviceId !== "string") {
			throw new ApiError("Widget deviceId must be a string");
		}
		const grid = parseGrid(item, type);
		const visible = item.visible === true;
		const name = typeof item.name === "string" && item.name ? item.name : type;
		// Preserve a client-assigned id so new widgets keep stable gridstack
		// identity; assign one otherwise.
		const id = typeof item.id === "string" && item.id ? item.id : randomUUID();
		if (independent) {
			// Channel widgets are device-independent: they carry their own data
			// source parameters, declared by the widget module (the dashboard
			// API owns their hub). Values may be missing/empty — they can be
			// set in the add form and edited later in the widget config editor.
			return {
				id,
				deviceId: typeof deviceId === "string" ? deviceId : "",
				type,
				name,
				...grid,
				visible,
				config: parseConfig(item.config, widgetConfigFields(type)),
			};
		}
		// A device widget carries a config only when its module declares the
		// fields; the module may additionally validate it (strictly when the
		// dashboard is created, leniently on later saves). Fleet widgets are
		// offered once and name their devices in that config instead of
		// binding to one.
		const deviceFields = deviceWidgetConfigFields(type);
		const fleet = isFleetWidgetType(type);
		if (item.config !== undefined && deviceFields.length === 0)
			throw new ApiError(`The ${type} widget accepts no config`);
		const validate = (boundDevice: string): Record<string, string> => {
			const config = parseConfig(item.config, deviceFields);
			try {
				validateDeviceWidgetConfig(type, config, {
					strict,
					status: boundDevice ? deviceStatus?.(boundDevice) : undefined,
					deviceStatus: (id) => deviceStatus?.(id),
					ownsDevice: (id) => ownsDevice(id, project),
					// Without a registry lookup every device counts as existing (so
					// a foreign id is rejected), like the device-bound branch below.
					deviceExists: (id) => !deviceExists || !!deviceExists(id),
				});
			} catch (err) {
				throw new ApiError(
					err instanceof Error ? err.message : "Invalid widget config",
				);
			}
			return config;
		};
		if (fleet)
			return {
				id,
				deviceId: "",
				type,
				name,
				...grid,
				visible,
				config: validate(""),
			};
		if (typeof deviceId !== "string" || deviceId === "")
			throw new ApiError("Widget needs a deviceId");
		// A widget may only bind to a device assigned to the dashboard's
		// project.
		// Exception on saves (strict=false): a widget bound to a device that no
		// longer exists is kept — the widget simply renders "No device" and the
		// user can remove it. Rejecting the whole save would brick any
		// dashboard that ever had a bound device pruned (even the save that
		// removes the widget itself would be rejected). The relaxation only
		// applies when the server can verify the device is actually gone, so
		// foreign/unknown devices are still rejected without a deviceExists
		// dependency.
		if (
			!ownsDevice(deviceId, project) &&
			(strict || !deviceExists || deviceExists(deviceId))
		)
			throw new ApiError(`Device not available: ${deviceId}`);
		const config = deviceFields.length > 0 ? validate(deviceId) : undefined;
		return {
			id,
			deviceId,
			type,
			name,
			...grid,
			visible,
			...(config ? { config } : {}),
		};
	});
}
