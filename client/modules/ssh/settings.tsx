/**
 * SSH extras for the Modules panel's Edit dialog (`editPanel`): the live
 * sshd state and Start / Stop / New password. The login account AND the
 * password are the module's visible `text` configFields in the same dialog —
 * the dialog's single Save persists both (`modules.configure` stages the
 * password; it reaches the account via chpasswd when sshd starts). The
 * device keeps the "password only changes while sshd is stopped" rule, and
 * "New password" stages its generated value immediately (then shows it to
 * copy — it is never masked, the operator can always read it from the UI).
 *
 * Default-exports its ModuleDef; the settings framework registers it from the
 * generated manifest (generated/modules.settings.ts) — no per-module imports.
 */

import { Actions, Button } from "@ui/components/";
import { confirmDialog } from "@ui/components/confirm";
import { t } from "@ui/i18n";
import m from "mithril";
import { roleServes } from "../../../shared/ui/role_view";
import type { ModuleContext, ModuleDef } from "../../frontend/modules";
import log from "./log";
import "./styles.css";

/** Live ssh state as last reported by the device (the status `ssh` fragment). */
interface SshStatus {
	user: string;
	active: boolean;
	password: string | null;
	passwordConfigured: boolean;
	pendingPassword: boolean;
}

let ssh: SshStatus | null = null;

/** Adopt a fresh status fragment (null when the ssh module is disabled). */
function adopt(status: SshStatus | null): void {
	ssh = status;
	m.redraw();
}

/** The login account exactly as shown in the dialog: the form value (the
 * module's `user` configField) wins, the live status is the fallback. */
const userOf = (ctx: ModuleContext): string => {
	const d = ctx.draft;
	if (typeof d?.user === "string" && d.user.trim() !== "") return d.user.trim();
	return ssh?.user ?? "root";
};

async function setRunning(ctx: ModuleContext, run: boolean): Promise<void> {
	if (
		!run &&
		!(await confirmDialog(t("dev.ssh_stop_confirm", { user: userOf(ctx) }), {
			danger: true,
		}))
	)
		return;
	// Start also persists the dialog's user (and the enabled flag) on the
	// device — the dialog's Save does too.
	const result = await ctx.run(() =>
		ctx.rpc.call<SshStatus>(run ? "ssh.start" : "ssh.stop", {
			user: userOf(ctx),
		}),
	);
	adopt(result);
	ctx.note(run ? t("mlog.done.started") : t("mlog.done.stopped"));
}

/** Stage a fresh generated password (it lands on the account at SSH start)
 * and fill the dialog's password field with it, so the operator sees it. */
async function newPassword(ctx: ModuleContext): Promise<void> {
	if (
		!(await confirmDialog(t("dev.ssh_reset_confirm", { user: userOf(ctx) }), {
			danger: true,
		}))
	)
		return;
	const result = await ctx.run(() =>
		ctx.rpc.call<{ user: string; password: string }>("ssh.reset_password", {
			user: userOf(ctx),
		}),
	);
	if (ssh) {
		ssh.user = result.user;
		ssh.password = result.password;
		ssh.pendingPassword = true;
	}
	if (ctx.draft) ctx.draft.password = result.password;
	ctx.note(t("set.ssh_reset_done", { user: result.user }));
	m.redraw();
}

/** Fetches the live state on open and follows the status pushes while open. */
const SshPanel: m.Component<{ ctx: ModuleContext }> = {
	oninit({ attrs, state }) {
		const st = state as SshPanelState;
		st.ctx = attrs.ctx;
		// The plain password + live `active` only come in the status pushes'
		// top-level `ssh` fragment, so the panel keeps its own subscription.
		st.off = attrs.ctx.rpc.on("status", (data) => {
			adopt(
				(data as { ssh?: SshStatus | null } | null | undefined)?.ssh ?? null,
			);
		});
		// The modules view masks the password as `{configured}` — the plain
		// value only lives in the status `ssh` fragment. The connect-time push
		// can arrive before the panel subscribes, so fetch the live state.
		void attrs.ctx.rpc
			.call<SshStatus | null>("ssh.status")
			.then((s) => {
				adopt(s);
				// The dialog's form starts blank; seed it from the live state
				// so a plain Save keeps the box's current login user and
				// password, and the operator always sees the password.
				if (s && st.ctx.draft) {
					if (!st.ctx.draft.user) st.ctx.draft.user = s.user;
					if (
						typeof s.password === "string" &&
						s.password !== "" &&
						!st.ctx.draft.password
					)
						st.ctx.draft.password = s.password;
				}
				m.redraw();
			})
			.catch(() => {});
	},
	onremove({ state }) {
		(state as SshPanelState).off?.();
	},
	view({ attrs, state }) {
		// The framework hands a fresh context (with the current dialog draft)
		// on every render — keep the latest so async callbacks read fresh
		// values (`panelState.draft` is replaced, not mutated, on input).
		(state as SshPanelState).ctx = attrs.ctx;
		const ctx = attrs.ctx;
		const active = ssh?.active ?? false;
		const busy = ctx.busy;
		return (
			<div class="mod-ssh">
				{active ? (
					<p class="muted">{t("set.ssh_stop_hint")}</p>
				) : (
					<p class="muted">{t("set.ssh_desc")}</p>
				)}
				<Actions>
					<Button
						type="button"
						label={t("ui.start")}
						disabled={busy || active}
						onclick={() => void setRunning(ctx, true)}
					/>
					<Button
						type="button"
						label={t("ui.stop")}
						class="danger"
						disabled={busy || !active}
						onclick={() => void setRunning(ctx, false)}
					/>
					<Button
						type="button"
						label={t("dev.ssh_new_password")}
						disabled={busy || active}
						title={active ? t("set.ssh_stop_hint") : undefined}
						onclick={() => void newPassword(ctx)}
					/>
				</Actions>
			</div>
		);
	},
};

/** The panel's per-mount state: the latest context + the status unsubscribe. */
interface SshPanelState {
	ctx: ModuleContext;
	off?: () => void;
}

export const def: ModuleDef = {
	id: "ssh",
	titleKey: "set.ssh",
	editPanel: true,
	log,
	visible: (ctx) => roleServes(ctx.role, "ssh"),
	render: (ctx) => m(SshPanel, { ctx }),
};

export default def;
