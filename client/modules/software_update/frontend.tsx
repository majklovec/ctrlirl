/*
 * Software-update card: the latest check (packages available, last check
 * time), the terminal result of the last update, the "Check now" / "Update
 * now" actions and the live `dist-upgrade` progress (download / unpack /
 * set-up, streamed on `update.progress`).
 *
 * State is module-owned. The snapshot loads once via `update.status`; the
 * live frames fold in through `handleEvent` and the result of a finished
 * update re-fetches the snapshot. `update.start` never blocks the RPC (the
 * backend runs the update in the background).
 */
import "./styles.css";
import { Button, Card, confirmDialog } from "@ui/components/";
import { card, type DeviceCard } from "@ui/device/store";
import { t } from "@ui/i18n";
import { moduleIcon } from "@ui/module_icon";
import m from "mithril";
import type { FrontendModule } from "@shared/contracts/frontend_module";
import type { Status } from "@shared/contracts/wire";
import log from "./log";
import type { UpdateCheckResult, UpdateProgress, UpdateStatus } from "./types";

interface UiState {
	loaded: boolean;
	auto: boolean;
	available: number | null;
	lastCheck: number | null;
	lastResult: number | string | null;
	checking: boolean;
	live: UpdateProgress | null;
	error: string | null;
}

const ui: UiState = {
	loaded: false,
	auto: true,
	available: null,
	lastCheck: null,
	lastResult: null,
	checking: false,
	live: null,
	error: null,
};

let booted = false;

/** Load the latest snapshot once. */
function boot(host: DeviceCard): void {
	if (booted) return;
	booted = true;
	void host.act<UpdateStatus>(null, "update.status").then((r) => {
		if (r) {
			ui.auto = r.auto;
			ui.available = r.available;
			ui.lastCheck = r.lastCheck;
			ui.lastResult = r.lastResult;
		}
		ui.loaded = true;
		m.redraw();
	});
}

/** Re-pull the snapshot after an update settles. */
function refresh(host: DeviceCard): void {
	void host.act<UpdateStatus>(null, "update.status").then((r) => {
		if (r) {
			ui.auto = r.auto;
			ui.available = r.available;
			ui.lastCheck = r.lastCheck;
			ui.lastResult = r.lastResult;
		}
		m.redraw();
	});
}

function checkNow(host: DeviceCard): void {
	if (ui.checking || ui.live) return;
	ui.checking = true;
	ui.error = null;
	m.redraw();
	void host.act<UpdateCheckResult>("update.check", "update.check").then((r) => {
		ui.checking = false;
		if (r) {
			ui.available = r.available;
			ui.lastCheck = r.lastCheck;
			if (r.error) ui.error = r.error;
		}
		m.redraw();
	});
}

function updateNow(host: DeviceCard): void {
	if (ui.live || ui.checking) return;
	void confirmDialog(t("update.confirm"), {
		okLabel: t("update.run"),
		danger: true,
	}).then((ok) => {
		if (!ok) return;
		ui.error = null;
		ui.live = { downloading: 0, unpacking: 0, setting_up: 0, total: 0 };
		m.redraw();
		void host.act<{ started: boolean }>("update.start", "update.start");
	});
}

/** Fold one live `update.progress` frame (the terminal frame re-fetches status). */
function onProgress(host: DeviceCard, data: unknown): void {
	const p = data as UpdateProgress | undefined;
	if (!p || typeof p.total !== "number") return;
	if (p.result !== undefined) {
		ui.lastResult = p.result;
		ui.live = null;
		refresh(host);
	} else {
		ui.live = p;
	}
	m.redraw();
}

function bar(label: string, count: number, total: number): m.Vnode {
	const pct = total > 0 ? Math.min(100, (100 * count) / total) : 0;
	return (
		<div class="su-row">
			<span class="su-row-label">{label}</span>
			<span class="su-row-count">
				{count}
				{total > 0 ? ` / ${total}` : ""}
			</span>
			<div class="su-bar" role="progressbar" aria-valuenow={Math.round(pct)}>
				<div class="su-bar-fill" style={{ width: `${pct}%` }} />
			</div>
		</div>
	);
}

function liveView(live: UpdateProgress): m.Vnode {
	return (
		<div class="su-live">
			{live.total === 0 ? (
				<span class="su-muted">{t("update.checking")}</span>
			) : (
				[
					bar(t("update.downloading"), live.downloading, live.total),
					bar(t("update.unpacking"), live.unpacking, live.total),
					bar(t("update.setting_up"), live.setting_up, live.total),
				]
			)}
		</div>
	);
}

function body(host: DeviceCard): m.Vnode {
	const available = ui.available;
	return (
		<Card title={t("update.title")} icon={moduleIcon("software_update")} class="mod-su-card">
			<div class="su-status">
				<span>
					{t("update.available")}:{" "}
					<strong>{available === null ? "—" : available}</strong>
				</span>
				{ui.lastCheck !== null ? (
					<span class="su-muted">
						{t("update.last_check")}: {new Date(ui.lastCheck).toLocaleString()}
					</span>
				) : null}
			</div>
			{ui.lastResult !== null ? (
				<div class={ui.lastResult === 0 ? "su-ok" : "su-error"}>
					{ui.lastResult === 0
						? `✓ ${t("update.done")}`
						: (ui.lastResult as string)}
				</div>
			) : null}
			{ui.live ? liveView(ui.live) : null}
			{ui.error ? <div class="su-error">⚠ {ui.error}</div> : null}
			<div class="su-actions">
				<Button
					label={t("update.check")}
					disabled={!!ui.live || ui.checking || !ui.auto}
					onclick={() => checkNow(host)}
				/>
				<Button
					label={t("update.run")}
					disabled={!!ui.live || ui.checking || !ui.auto}
					onclick={() => updateNow(host)}
				/>
			</div>
		</Card>
	);
}

const cardComp = {
	view(_v: m.Vnode): m.Vnode {
		boot(card);
		return body(card);
	},
};

const module: FrontendModule = {
	id: "software_update",
	kind: "device-card",
	title: "Software Update",
	order: 90,
	log,
	// The module is optional (default-off); hide its card until the operator
	// enables it — `moduleCards` keeps only `available(status)` modules.
	available: (status) => status.modules.software_update?.enabled === true,
	defaultSize: { w: 4, h: 6 },
	minSize: { w: 3, h: 5 },
	handleEvent: (event, data, host) => {
		if (event === "update.progress") onProgress(host ?? card, data);
	},
	component: (_status: Status) => m(cardComp),
};

export default module;
