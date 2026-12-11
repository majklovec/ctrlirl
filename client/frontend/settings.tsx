/*
 * Device settings — a Mithril view over the WebSocket API. Device-level
 * fields (hostname, role, color, remote connection) are saved here; each
 * module's own configuration card lives in `modules/<id>/settings.tsx` and
 * is auto-registered by the module framework from the generated manifest.
 */

import {
	Actions,
	Break,
	Button,
	Card,
	ConnectionBadge,
	Field,
	Form,
	Input,
	Options,
	Page,
	Select,
	TitleWithBack,
} from "@ui/components/";
import { LanguageSelect, t } from "@ui/i18n";
import { RpcClient, socketUrl } from "@ui/services/rpc";
import { HOSTNAME_PATTERN, mountPage, setHeaderColor } from "@ui/util";
import m, { type Vnode } from "mithril";
import type { ModulesView, Settings } from "../../shared/contracts/wire";
import type { LogEntry, LogEvent } from "../../shared/log_messages";
import { errorMessage } from "../../shared/util";
import { DEFAULT_COLOR } from "../../shared/validate";
import {
	bindPanel,
	loadPanel,
	modulePanelCard,
	setPanelLock,
} from "./module_panel";
import {
	bind,
	refreshDevice,
	renderEditPanel,
	renderModuleCards,
	setDraftRole,
} from "./modules";

const state = {
	connected: false,
	settings: null as Settings | null,
	/** True while the device UI is password-guarded (the Sign out button shows). */
	auth: false,
	message: "",
	saving: false,
	/** A role-change install is running: `at` timestamps the log collection
	 *  (the section "Install" entries from this moment on) and `log` holds
	 *  the streamed lines shown under the device card. */
	install: null as { at: number; log: LogEntry[] } | null,
};

let installTimer: ReturnType<typeof setInterval> | undefined;

/** Track a role-change install: lock the modules panel, collect its log and
 *  tick the overlay timer once a second. */
function startInstallWatch(): void {
	state.install = { at: Date.now(), log: [] };
	setPanelLock(state.install.at);
	if (installTimer === undefined) installTimer = setInterval(m.redraw, 1000);
	m.redraw();
}

function stopInstallWatch(): void {
	if (installTimer !== undefined) {
		clearInterval(installTimer);
		installTimer = undefined;
	}
	state.install = null;
	setPanelLock(false);
}

async function signOut(): Promise<void> {
	try {
		await fetch("/logout", { method: "POST", cache: "no-store" });
	} finally {
		location.replace("/login/");
	}
}

/** Editable copy of the settings; the token is write-only (never sent back by the device). */
const draft = {
	hostname: "",
	role: "",
	color: DEFAULT_COLOR,
	remoteUrl: "",
	remoteToken: "",
};

const rpc = new RpcClient(() => socketUrl("../ws"));
bind(rpc);
bindPanel(rpc, renderEditPanel);
rpc.on("open", () => {
	state.connected = true;
	state.settings = null;
	m.redraw();
	void load();
	void rpc
		.call<{ auth?: boolean }>("status")
		.then((s) => {
			state.auth = s?.auth === true;
			m.redraw();
		})
		.catch(() => {});
});
rpc.on("close", () => {
	state.connected = false;
	m.redraw();
});
// The role install streams its progress as `log` events (section "Install");
// collect them from the moment the role-change save started so the device
// card can show the install log and the modules panel's timer stays honest.
rpc.on("log", (data?: unknown) => {
	const install = state.install;
	if (install === null) return;
	let changed = false;
	for (const entry of (data as LogEvent | undefined)?.entries ?? []) {
		if (entry.section !== "Install" || entry.at < install.at) continue;
		const at = install.log.findIndex((e) => e.id === entry.id);
		if (at === -1) install.log.push(entry);
		else install.log[at] = entry;
		changed = true;
	}
	if (changed) m.redraw();
});
// Live status pushes (ssh start/stop/password, srtla control, …) refresh the
// module cards so their state (e.g. the ssh `active` flag and password) never
// lags behind the device. The push carries {settings, modules, role} already.
rpc.on("status", (data) => {
	if (state.settings)
		refreshDevice({
			settings: state.settings,
			modules: (data as { modules: ModulesView }).modules,
			role: draft.role,
		});
});

/** Run an RPC call, routing its error message into `state.message`; redraws afterwards. */
async function run<T>(call: () => Promise<T>): Promise<T | undefined> {
	try {
		return await call();
	} catch (error: unknown) {
		state.message = errorMessage(error);
		return undefined;
	} finally {
		m.redraw();
	}
}

async function load(): Promise<void> {
	// Right after a (re)start the device link to the server is flapping and
	// the first fetch can time out; retry a few times before giving up.
	let result: [{ settings: Settings }, { modules: ModulesView }] | undefined;
	for (let attempt = 0; attempt < 5; attempt++) {
		if (attempt > 0) await new Promise((r) => setTimeout(r, 1500));
		result = await run(() =>
			Promise.all([
				rpc.call<{ settings: Settings }>("settings.get"),
				rpc.call<{ modules: ModulesView }>("modules.list"),
			]),
		);
		if (result) break;
	}
	if (!result) return;
	const [settings, modules] = result;
	state.settings = settings.settings;
	Object.assign(draft, {
		hostname: settings.settings.hostname,
		role: settings.settings.role,
		color: settings.settings.color,
		remoteUrl: settings.settings.remoteUrl,
	});
	refreshDevice({
		settings: settings.settings,
		modules: modules.modules,
		role: draft.role,
	});
	setHeaderColor(settings.settings.color);
	void loadPanel();
}

async function save(): Promise<void> {
	state.saving = true;
	state.message = "";
	const { remoteToken, ...rest } = draft;
	// A role change also uninstalls / installs the host rules on the device
	// (can take minutes) — wait as long as the setup wizard's install step.
	// While it runs: show the install log, lock and blur the modules panel.
	const roleChanged =
		state.settings !== null && draft.role !== state.settings.role;
	if (roleChanged) startInstallWatch();
	try {
		const result = await run(() =>
			rpc.call<{ settings: Settings }>(
				"settings.update",
				{
					...rest,
					...(remoteToken ? { remoteToken } : {}),
				},
				30 * 60 * 1000,
			),
		);
		if (result) {
			state.saving = false;
			draft.remoteToken = "";
			state.message = roleChanged
				? `${t("set.saved")} ${t("set.restart_required")}`
				: t("set.saved");
			// Parameters may have changed on the device side; drop the socket so
			// the reconnect re-fetches fresh settings (hostname, role, color, …).
			rpc.reconnect();
		}
	} finally {
		state.saving = false;
		stopInstallWatch();
		// Fresh module rows (the new role's / toggles) under the live view.
		void loadPanel();
	}
}

function settingsCard(): Vnode {
	const tokenPlaceholder = !state.settings
		? t("set.token_ph_unchanged")
		: state.settings.hasRemoteToken
			? t("set.token_ph_configured")
			: t("set.token_ph_missing");
	return (
		// Keyed: the device card shares the page fragment with the (keyed)
		// module cards — a mixed keyed/unkeyed fragment throws in Mithril 2.3.
		<Card key="device">
			<p class="muted">{t("set.description")}</p>
			<Form onSubmit={save}>
				<Field
					label={t("set.hostname")}
					control={
						<Input target={draft} prop="hostname" pattern={HOSTNAME_PATTERN} />
					}
				/>
				<Field
					label={t("set.role")}
					control={
						<Select
							target={draft}
							prop="role"
							onChange={() => setDraftRole(draft.role)}
						>
							<Options
								pairs={(state.settings?.roleDefinitions ?? []).map(
									({ id, titleKey }) => [id, t(titleKey)] as const,
								)}
							/>
						</Select>
					}
				/>
				<Break />
				<Field
					label={t("set.color")}
					control={
						<Input
							target={draft}
							prop="color"
							type="color"
							onChange={setHeaderColor}
						/>
					}
				/>
				<Break />
				<Field label={t("ui.language_label")} control={<LanguageSelect />} />
				<Break />
				<Field
					label={t("set.remote_url")}
					control={
						<Input
							target={draft}
							prop="remoteUrl"
							placeholder="wss://control.example/device"
						/>
					}
				/>
				<Field
					label={t("set.remote_token")}
					control={
						<Input
							target={draft}
							prop="remoteToken"
							type="password"
							autocomplete="off"
							placeholder={tokenPlaceholder}
						/>
					}
				/>
				<Break />
				<Actions>
					<Button label={t("set.save")} type="submit" disabled={state.saving} />
				</Actions>
			</Form>
			<p class="muted" role="status">
				{state.message}
			</p>
			{/* Role-change install progress (the modules panel is blurred and
			 * locked under its timer overlay while this runs). */}
			{state.install === null ? null : (
				<div class="install-log">
					<span class="install-log-title">{t("setup.install_log")}</span>
					<code class="install-log-entries">
						{state.install.log.length
							? state.install.log.map((entry) => (
									<li key={entry.id} class={`install-log-${entry.level}`}>
										{entry.message}
										{(entry.count ?? 1) > 1 ? ` ×${entry.count}` : null}
									</li>
								))
							: t("setup.install_wait")}
					</code>
				</div>
			)}
			{state.auth ? (
				<Actions>
					<Button
						label={t("ui.logout")}
						class="secondary"
						onclick={() => void signOut()}
					/>
				</Actions>
			) : null}
		</Card>
	);
}

const App: m.Component = {
	view: () => (
		<Page
			title={
				<TitleWithBack href="../" backLabel={t("set.back")}>
					{t("set.title")}
				</TitleWithBack>
			}
			headerRight={<ConnectionBadge connected={state.connected} />}
		>
			{/* The device card, the modules panel and the module cards must share
			 * ONE children array: passing two JSX children would make <main>{children}
			 * a fragment of a keyed vnode (the device card) next to an unkeyed array
			 * (the module cards), and a mixed fragment throws in Mithril 2.3. Flattening
			 * them keeps every child keyed. */}
			{[settingsCard(), modulePanelCard(), ...renderModuleCards()]}
		</Page>
	),
};

void mountPage(() => t("set.title"), App);
