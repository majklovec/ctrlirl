// DHCP server card: the DHCP + NAT status dots and the live lease table.
//
// Stateless by design (matches the other device cards): the backend pushes a
// retained `dhcp.status` frame every 5 s while the module runs, and this view
// renders the newest frame (falling back to the merged `dhcp` status
// fragment when no frame has arrived yet — e.g. while the module is off).

import "./styles.css";
import { Card } from "@ui/components/";
import { card, type DeviceCard } from "@ui/device/store";
import { t } from "@ui/i18n";
import { moduleIcon } from "@ui/module_icon";
import m from "mithril";
import type { FrontendModule } from "@shared/contracts/frontend_module";
import type { Status } from "@shared/contracts/wire";
import log from "./log";
import type { DhcpLease, DhcpServerStatus } from "./types";

/** The newest `dhcp.status` frame, or undefined before the first push. */
function liveFrame(host: DeviceCard): DhcpServerStatus | undefined {
	const entry = host.st.events.get("dhcp.status");
	const data = entry?.data as DhcpServerStatus | undefined;
	return data && Array.isArray(data.leases) ? data : undefined;
}

/** The merged `dhcp` status fragment (the backend serves it even when the
 * module is off — the frame push only runs while it is enabled). */
function statusFragment(
	status: Status | undefined,
): DhcpServerStatus | undefined {
	const dhcp = (status as { dhcp?: unknown } | undefined)?.dhcp as
		| DhcpServerStatus
		| undefined;
	return dhcp && Array.isArray(dhcp.leases) ? dhcp : undefined;
}

/** "∞" for a static lease, "expired" for a past expiry, otherwise "Xh Ym" / "Ym". */
function expiresLabel(lease: DhcpLease): string {
	if (lease.expiresAt === 0) return "∞";
	const left = lease.expiresAt * 1000 - Date.now();
	if (left <= 0) return t("dev.dhcp.expired");
	const minutes = Math.floor(left / 60_000);
	const hours = Math.floor(minutes / 60);
	return hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

function dot(on: boolean, label: string, title: string): m.Vnode {
	return (
		<span class={`dhcp-dot ${on ? "dhcp-dot-on" : ""}`.trim()} title={title}>
			{label}
		</span>
	);
}

function leasesTable(leases: DhcpLease[]): m.Children {
	if (!leases.length)
		return <p class="dhcp-empty muted">{t("dev.dhcp.no_leases")}</p>;
	return (
		<table class="dhcp-table">
			<thead>
				<tr>
					<th>{t("dev.dhcp.ip")}</th>
					<th>{t("dev.dhcp.hostname")}</th>
					<th>{t("dev.dhcp.mac")}</th>
					<th>{t("dev.dhcp.expires")}</th>
				</tr>
			</thead>
			<tbody>
				{leases.map((lease, i) => (
					<tr key={i}>
						<td>
							<a href={`http://${lease.ip}`}>{lease.ip}</a>
						</td>
						<td>{lease.hostname || "—"}</td>
						<td>{lease.mac}</td>
						<td>{expiresLabel(lease)}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

function dhcpBody(host: DeviceCard, status: Status | undefined): m.Vnode {
	const data = liveFrame(host) ?? statusFragment(status);
	return (
		<Card title={t("dev.dhcp.server_title")} icon={moduleIcon("dhcp_server")} class="mod-dhcp-card">
			{data ? (
				<>
					<div class="dhcp-head">
						{dot(data.active, t("dev.dhcp.title"), t("dev.dhcp.title"))}
						{dot(data.natActive, t("dev.dhcp.nat"), t("dev.dhcp.nat"))}
					</div>
					{data.lastError ? (
						<div class="dhcp-error">⚠ {data.lastError}</div>
					) : null}
					{leasesTable(data.leases)}
				</>
			) : (
				<p class="dhcp-empty muted">{t("dev.dhcp.title")}</p>
			)}
		</Card>
	);
}

const dhcpCardComp = {
	view(_v: m.Vnode): m.Vnode {
		return dhcpBody(card, card.st.status ?? undefined);
	},
};

const dhcpServerModule: FrontendModule = {
	id: "dhcp_server",
	kind: "device-card",
	title: "DHCP Server",
	order: 35,
	log,
	// Only for boxes that actually run the module — hidden while its slice is
	// disabled (or the role does not list it, e.g. non-relay devices).
	available: (status) => status.modules?.dhcp_server?.enabled === true,
	defaultSize: { w: 4, h: 6 },
	minSize: { w: 3, h: 4 },
	component: (_status: Status) => m(dhcpCardComp),
};

export default dhcpServerModule;
