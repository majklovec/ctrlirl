/*
 * UVC card: one panel per connected camera, a row per supported UVC standard
 * control — a number input (min/max from `uvc.range`) per field, a dropdown
 * for named bitmap controls — with the current value from `uvc.get`. Apply
 * writes through `uvc.set`; `uvc.changed` events invalidate the affected row
 * so the readout refreshes.
 */
import "./styles.css";
import { Card } from "@ui/components/";
import { card, type DeviceCard } from "@ui/device/store";
import { t } from "@ui/i18n";
import { moduleIcon } from "@ui/module_icon";
import m from "mithril";
import type { FrontendModule } from "@shared/contracts/frontend_module";
import type { Status } from "@shared/contracts/wire";
import log from "./log";
import type { UvcStatus } from "./types";

/** One camera from `uvc.list` (the status fragment carries no control names). */
interface UvcListEntry {
	deviceAddress: number;
	vid: number;
	pid: number;
	name: string;
	controls: string[];
}

/** One `uvc.describe` field (control fields in `set` order). */
interface UvcField {
	name: string;
	type: "NUMBER" | "BITMAP" | "BOOLEAN";
	options?: Record<string, number>;
}

/** One control's min/max — a pair, or per-field arrays (pan/tilt style). */
type UvcRange = { min: number; max: number } | { min: number[]; max: number[] };

/** The per-control readout state (loaded once per card lifetime). */
interface ControlRow {
	fields: UvcField[];
	loading: boolean;
	/** The current value per field (undefined = unsupported / failed). */
	value?: number[];
	/** The min per field (undefined = unsupported). */
	min?: number[];
	/** The max per field. */
	max?: number[];
	/** One draft per field (what the operator typed), as raw input text. */
	draft: string[];
}

const rows = new Map<string, ControlRow>(); // `${address}:${control}`
/** Rows invalidated by a `uvc.changed` event (refetched on the next view). */
const dirty = new Set<string>();
/** The camera list (by deviceAddress), from the last `uvc.list`. */
const lists = new Map<number, UvcListEntry>();
let listLoading: Promise<void> | null = null;

const keyOf = (address: number, control: string): string =>
	`${address}:${control}`;

/** Refresh the camera list (guarded — one in-flight `uvc.list` at a time). */
function ensureList(host: DeviceCard): Promise<void> {
	if (!listLoading) {
		listLoading = (async () => {
			try {
				const list = (await host.act<UvcListEntry[]>(null, "uvc.list")) ?? [];
				lists.clear();
				for (const entry of list) lists.set(entry.deviceAddress, entry);
			} finally {
				listLoading = null;
			}
		})();
	}
	return listLoading;
}

/**
 * The min/max per field of `range` (a pair for single-field controls, an
 * array for multi-field ones) — `undefined` when the device does not answer.
 */
function rangePerField(
	range: UvcRange | undefined,
	fieldCount: number,
): [number[], number[]] | undefined {
	if (range === undefined) return undefined;
	const min = Array.isArray(range.min) ? range.min : [range.min];
	const max = Array.isArray(range.max) ? range.max : [range.max];
	if (min.length < fieldCount || max.length < fieldCount) return undefined;
	return [min, max];
}

/** Load one control row (describe + get + range, in parallel, once). */
function ensureRow(host: DeviceCard, address: number, control: string): void {
	const key = keyOf(address, control);
	if (dirty.has(key)) {
		// A `uvc.changed` event arrived — refetch this row from the device.
		dirty.delete(key);
		rows.delete(key);
	}
	if (rows.get(key) !== undefined) return;
	const row: ControlRow = { fields: [], loading: true, draft: [] };
	rows.set(key, row);
	void (async () => {
		const [fields, value, range] = await Promise.all([
			(
				(await host.act<{ fields: UvcField[] } | undefined>(
					null,
					"uvc.describe",
					{
						control,
					},
				)) ?? { fields: [] }
			).fields,
			host
				.act<Record<string, number> | undefined>(null, "uvc.get", {
					deviceAddress: address,
					control,
				})
				.catch(() => undefined),
			host
				.act<UvcRange | undefined>(null, "uvc.range", {
					deviceAddress: address,
					control,
				})
				.catch(() => undefined),
		]);
		row.fields = fields;
		row.loading = false;
		row.value =
			value !== undefined ? fields.map((f) => value[f.name] ?? 0) : undefined;
		const limits = rangePerField(range, fields.length);
		if (limits !== undefined) [row.min, row.max] = limits;
		row.draft = (row.value ?? fields.map(() => undefined)).map((v) =>
			v === undefined ? "" : String(v),
		);
		m.redraw();
	})();
}

/** Write the draft of one control (disabled while in flight). */
function applyRow(
	host: DeviceCard,
	address: number,
	control: string,
	row: ControlRow,
): void {
	const values: number[] = [];
	for (const d of row.draft) {
		const n = Number(d);
		if (d.trim() === "" || !Number.isFinite(n)) return;
		values.push(n);
	}
	void host.act(keyOf(address, control), "uvc.set", {
		deviceAddress: address,
		control,
		values,
	});
}

/** `uvc.changed` — the row's value is stale; refetch it on the next view. */
function onEvent(event: string, data: unknown): void {
	if (event !== "uvc.changed") return;
	const d = data as { deviceAddress?: number; control?: string };
	if (d.deviceAddress !== undefined && d.control !== undefined)
		dirty.add(keyOf(d.deviceAddress, d.control));
	m.redraw();
}

/** One control row: label, one input per field, the apply button. */
function controlRow(
	host: DeviceCard,
	address: number,
	control: string,
): m.Vnode {
	ensureRow(host, address, control);
	const key = keyOf(address, control);
	const row = rows.get(key);
	if (!row) return <div key={control} class="uvc-row" />;
	const disabled = host.busy.has(key) || row.loading;
	return (
		<div class="uvc-row">
			<span class="uvc-row-label">{control.replace(/_/g, " ")}</span>
			{row.fields.map((f, i) => {
				const opts = f.options;
				if (f.type !== "NUMBER" && opts)
					return (
						<select
							key={f.name}
							class="uvc-row-input"
							value={row.draft[i] ?? ""}
							disabled={disabled}
							onchange={(e: Event) => {
								row.draft[i] = (e.target as HTMLSelectElement).value;
								m.redraw();
							}}
						>
							<option value=""></option>
							{Object.entries(opts).map(([label, v]) => (
								<option key={label} value={v}>
									{label}
								</option>
							))}
						</select>
					);
				return (
					<input
						key={f.name}
						class="uvc-row-input"
						type="number"
						value={row.draft[i] ?? ""}
						min={row.min?.[i]}
						max={row.max?.[i]}
						disabled={disabled}
						oninput={(e: Event) => {
							row.draft[i] = (e.target as HTMLInputElement).value;
							m.redraw();
						}}
					/>
				);
			})}
			<button
				type="button"
				class="uvc-row-apply"
				disabled={disabled || row.draft.some((d) => d.trim() === "")}
				onclick={() => applyRow(host, address, control, row)}
			>
				{t("uvc.apply")}
			</button>
		</div>
	);
}

/** One camera panel: the header + a row per advertised control. */
function cameraPanel(host: DeviceCard, status: UvcStatus): m.Vnode[] {
	return status.devices.map((dev) => {
		const entry = lists.get(dev.address);
		return (
			<div key={dev.address} class="uvc-cam">
				<div class="uvc-cam-head">
					<span class="uvc-cam-name">{dev.name}</span>
					<span class="uvc-cam-id">
						{entry
							? `0x${entry.vid.toString(16).padStart(4, "0")}:${entry.pid
									.toString(16)
									.padStart(4, "0")} · ${dev.address}`
							: `addr ${dev.address}`}
					</span>
				</div>
				{(entry?.controls ?? []).map((control) =>
					controlRow(host, dev.address, control),
				)}
			</div>
		);
	});
}

function uvcBody(host: DeviceCard, status: Status): m.Vnode {
	const uvc = (status.uvc as UvcStatus | undefined) ?? {
		available: false,
		devices: [],
	};
	if (!uvc.available)
		return (
			<Card class="uvc-card" title={t("uvc.title")} icon={moduleIcon("uvc")}>
				<div class="uvc-empty">{t("uvc.deps_usb")}</div>
			</Card>
		);
	return (
		<Card class="uvc-card" title={t("uvc.title")} icon={moduleIcon("uvc")}>
			{uvc.devices.length === 0 ? (
				<div class="uvc-empty">{t("uvc.no_cameras")}</div>
			) : (
				cameraPanel(host, uvc)
			)}
		</Card>
	);
}

const uvcCardComp = {
	oncreate(_v: m.Vnode): void {
		// The control names live on `uvc.list` (the status is a summary) —
		// fetch once per card.
		void ensureList(card);
	},
	view(_v: m.Vnode): m.Vnode {
		return uvcBody(card, card.st.status ?? ({} as Status));
	},
};

const uvcModule: FrontendModule = {
	id: "uvc",
	kind: "device-card",
	title: "UVC cameras",
	icon: "📷",
	order: 65,
	log,
	// Optional (default-off) — hide the card until the operator enables it.
	available: (status) => status.modules.uvc?.enabled === true,
	defaultSize: { w: 4, h: 5 },
	minSize: { w: 3, h: 3 },
	handleEvent: onEvent,
	component: (_status: Status) => m(uvcCardComp),
};

export default uvcModule;
