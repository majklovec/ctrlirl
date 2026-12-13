/**
 * CtrLink streamer settings (encoder side): MTU/keepalive, uplink
 * auto-registration, and the relay-facing control plane (spec 100-ctrlink
 * §6.4/§6.6/§6.3 + protocol.md): the WebSocket port relays connect to and
 * the optional token shared with relays. TUN names and IPs are derived from
 * the relay/interface ordinals, so there is no base address to configure.
 * Relays are learned via UDP discovery, so there is no relay endpoint to
 * configure here. A warning is shown when auto-registration is off (manual
 * mode).
 */
import {
	Actions,
	Button,
	Checkbox,
	CheckField,
	Field,
	Form,
	Input,
} from "@ui/components/";
import { t } from "@ui/i18n";
import m from "mithril";
import type { ModulesView } from "../../../shared/contracts/wire";
import { roleServes } from "../../../shared/ui/role_view";
import type { ModuleContext, ModuleDef } from "../../frontend/modules";
import type { CtrlinkStreamerView } from "./types";

/** Editable copy detached from the view (numeric fields kept as input strings). */
const draft = {
	prefixLength: "24",
	mtu: "1400",
	keepaliveIntervalMs: "5000",
	autoRegisterUplink: true,
	runtimeStatusFile: "/tmp/ctrlink-status.json",
	wsPort: "8190",
	announceToken: "",
	logLevel: "info",
};

async function save(ctx: ModuleContext): Promise<void> {
	const result = await ctx.run(() =>
		ctx.rpc.call<{ modules: ModulesView }>("modules.configure", {
			id: "ctrlink_streamer",
			config: {
				prefixLength: Number(draft.prefixLength),
				mtu: Number(draft.mtu),
				keepaliveIntervalMs: Number(draft.keepaliveIntervalMs),
				autoRegisterUplink: draft.autoRegisterUplink,
				runtimeStatusFile: draft.runtimeStatusFile,
				wsPort: Number(draft.wsPort),
				announceToken: draft.announceToken,
				logLevel: draft.logLevel,
			},
		}),
	);
	ctx.setModules(result.modules);
	ctx.note(t("set.saved"));
}

/** The transport tuning fields: prefix length, MTU, keepalive,
 * WS port and the announce token. Kept as its own builder so the settings
 * form reads as one field per row. */
function tuningFields(): m.Children {
	return (
		<>
			<Field
				key="prefix"
				label={t("dev.mstream.prefix")}
				control={
					<Input
						target={draft}
						prop="prefixLength"
						name="prefixLength"
						type="number"
						min={0}
						max={32}
					/>
				}
			/>
			<Field
				key="mtu"
				label={t("dev.mstream.mtu")}
				control={
					<Input
						target={draft}
						prop="mtu"
						name="mtu"
						type="number"
						min={1}
						max={65535}
					/>
				}
			/>
			<Field
				key="keepalive"
				label={t("dev.mstream.keepalive")}
				control={
					<Input
						target={draft}
						prop="keepaliveIntervalMs"
						name="keepaliveIntervalMs"
						type="number"
						min={1}
					/>
				}
			/>
			<Field
				key="wsport"
				label={t("dev.mstream.ws_port")}
				control={
					<Input
						target={draft}
						prop="wsPort"
						name="wsPort"
						type="number"
						min={1}
						max={65535}
					/>
				}
			/>
			<Field
				key="token"
				label={t("dev.mstream.announce_token")}
				control={
					<Input
						target={draft}
						prop="announceToken"
						name="announceToken"
						type="text"
						placeholder="—"
					/>
				}
			/>
		</>
	);
}

/** The auto-uplink checkbox plus its warning paragraph (keyed in both
 * branches — see the note in the form). */
function autoupFields(): m.Children {
	return (
		<>
			<CheckField
				key="autoup"
				label={t("dev.mstream.autoup")}
				control={
					<Checkbox
						target={draft}
						prop="autoRegisterUplink"
						name="autoRegisterUplink"
					/>
				}
			/>
			{/* Every Form child here is keyed, so the conditional must stay
	                    keyed in both branches: `cond && <keyed>` leaves a keyless `false`
	                    hole in the array, and a mixed fragment throws in Mithril 2.3.
	                    Use a keyed empty fragment for the hidden branch. */}
			{draft.autoRegisterUplink ? (
				m.fragment({ key: "autoup-warn" }, [])
			) : (
				<p key="autoup-warn" class="muted">
					{t("dev.mstream.autoup_off_warn")}
				</p>
			)}
		</>
	);
}

/** The runtime fields: status file path and log level. */
function runtimeFields(): m.Children {
	return (
		<>
			<Field
				key="statusfile"
				label={t("dev.mstream.status_file")}
				control={
					<Input
						target={draft}
						prop="runtimeStatusFile"
						name="runtimeStatusFile"
						placeholder="/tmp/ctrlink-status.json"
					/>
				}
			/>
			<Field
				key="loglevel"
				label={t("dev.mstream.log_level")}
				control={
					<select
						name="logLevel"
						value={draft.logLevel}
						onchange={(e: Event) => {
							draft.logLevel = (e.target as HTMLSelectElement).value;
							m.redraw();
						}}
					>
						{["trace", "debug", "info", "warn", "error"].map((l) => (
							<option key={l} value={l}>
								{l}
							</option>
						))}
					</select>
				}
			/>
		</>
	);
}

const def: ModuleDef = {
	id: "ctrlink_streamer",
	titleKey: "dev.card.ctrlink_streamer",
	visible: (ctx) => roleServes(ctx.role, "ctrlink_streamer"),
	refresh: (ctx) => {
		if (ctx.busy) return;
		// biome-ignore lint/complexity/useLiteralKeys: dynamic module-id key
		const view = ctx.modules["ctrlink_streamer"] as unknown as
			| CtrlinkStreamerView
			| undefined;
		const c = view?.config;
		draft.prefixLength = String(c?.prefixLength ?? 24);
		draft.mtu = String(c?.mtu ?? 1400);
		draft.keepaliveIntervalMs = String(c?.keepaliveIntervalMs ?? 5000);
		draft.autoRegisterUplink = c?.autoRegisterUplink ?? true;
		draft.runtimeStatusFile =
			c?.runtimeStatusFile ?? "/tmp/ctrlink-status.json";
		draft.wsPort = String(c?.wsPort ?? 8190);
		draft.announceToken = c?.announceToken ?? "";
		draft.logLevel = c?.logLevel ?? "info";
	},
	render: (ctx) => {
		return (
			<Form onSubmit={() => void save(ctx)}>
				{tuningFields()}
				{autoupFields()}
				{runtimeFields()}
				<Actions key="actions">
					<Button type="submit" label={t("set.save")} disabled={ctx.busy} />
				</Actions>
			</Form>
		);
	},
};

export default def;
