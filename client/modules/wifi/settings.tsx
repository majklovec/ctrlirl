/**
 * WiFi extras for the Modules panel's Edit dialog (`editPanel`): the live
 * connection state, the scanned networks (tapping one fills the SSID field)
 * and Scan / Disconnect. The network parameters themselves are the module's
 * `configFields` in the same dialog; Save stores them and restarts the
 * module, which connects to the stored network.
 *
 * Default-exports its ModuleDef; the settings framework registers it from the
 * generated manifest (generated/modules.settings.ts) — no per-module imports.
 */

import { Actions, Button } from "@ui/components/";
import { t } from "@ui/i18n";
import m from "mithril";
import { roleServes } from "../../../shared/ui/role_view";
import type { ModuleContext, ModuleDef } from "../../frontend/modules";
import log from "./log";
import "./styles.css";
import type { WifiNetwork, WifiStatus } from "./types";

let wifi: WifiStatus | null = null;

function adopt(status: WifiStatus | null): void {
	wifi = status;
	m.redraw();
}

async function scan(ctx: ModuleContext): Promise<void> {
	const { networks } = await ctx.run(() =>
		ctx.rpc.call<{ networks: WifiNetwork[] }>("wifi.scan"),
	);
	adopt({ available: true, client: wifi?.client ?? null, networks });
}

async function disconnect(ctx: ModuleContext): Promise<void> {
	adopt(await ctx.run(() => ctx.rpc.call<WifiStatus>("wifi.disconnect")));
	ctx.note(t("mlog.done.wifi_disconnected"));
}

/** A scanned row's label (signal + security flags). */
const netLabel = (net: WifiNetwork): string =>
	`${net.strength}%${net.security ? ` · ${net.security}` : ""}`;

function stateLine(): string {
	if (wifi?.client)
		return t("set.wifi_connected", {
			ssid: wifi.client.ssid,
			ip: wifi.client.ip ?? "—",
		});
	return wifi?.available === false
		? t("set.wifi_no_device")
		: t("set.wifi_not_connected");
}

/** Fetches the live state on open and follows the status pushes while open. */
const WifiPanel: m.Component<{ ctx: ModuleContext }> = {
	oninit({ attrs, state }) {
		(state as { off?: () => void }).off = attrs.ctx.rpc.on("status", (data) => {
			const next = (data as { wifi?: WifiStatus | null } | null)?.wifi;
			if (next !== undefined) adopt(next);
		});
		void attrs.ctx.rpc
			.call<WifiStatus | null>("wifi.status")
			.then(adopt)
			.catch(() => {});
	},
	onremove({ state }) {
		(state as { off?: () => void }).off?.();
	},
	view({ attrs: { ctx } }) {
		const networks = wifi?.networks ?? [];
		const pick = (ssid: string) => {
			if (ctx.draft) ctx.draft.ssid = ssid;
			m.redraw();
		};
		return (
			<div class="mod-wifi">
				<p class="muted">{stateLine()}</p>
				{networks.length > 0 ? (
					<ul class="wifi-networks">
						{networks.map((net) => (
							<li key={net.ssid} class={net.inUse ? "in-use" : undefined}>
								<button type="button" onclick={() => pick(net.ssid)}>
									<span>{net.ssid}</span>
									<span class="muted">{netLabel(net)}</span>
								</button>
							</li>
						))}
					</ul>
				) : (
					<p class="muted">{t("set.wifi_no_networks")}</p>
				)}
				<Actions>
					<Button
						type="button"
						label={t("set.wifi_scan")}
						disabled={ctx.busy || wifi?.available === false}
						onclick={() => void scan(ctx).catch(() => {})}
					/>
					<Button
						type="button"
						label={t("set.wifi_disconnect")}
						class="danger"
						disabled={ctx.busy || !wifi?.client}
						onclick={() => void disconnect(ctx).catch(() => {})}
					/>
				</Actions>
			</div>
		);
	},
};

export const def: ModuleDef = {
	id: "wifi",
	titleKey: "set.wifi",
	editPanel: true,
	log,
	visible: (ctx) => roleServes(ctx.role, "wifi"),
	render: (ctx) => m(WifiPanel, { ctx }),
};

export default def;
