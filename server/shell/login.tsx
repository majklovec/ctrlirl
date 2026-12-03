/* Sign-in page: exchanges a username + password for the session cookie. */

import { apiJson } from "@ui/api_client";
import { Card, Footer, LoginForm } from "@ui/components/";
import { i18nReady, t } from "@ui/i18n";
import { mountPage } from "@ui/util";
import m from "mithril";
import logoUrl from "../../shared/assets/img/logo-ctrlirl.png";

// Show a one-time "account created" note when we just came back from /register.
const params = new URLSearchParams(location.search);
const registered = params.has("registered");
// Bounced back from a failed OAuth sign-in (the server logs the details).
const oauthError = params.has("oauth_error");

// Credentials may arrive via the querystring (?username=...&password=...);
// we prefill the form and, when both are present, sign in automatically.
const queryUsername = params.get("username") ?? "";
const queryPassword = params.get("password") ?? "";

// When we were bounced here by a protected route, return to the original
// path (only accept same-site relative targets).
const nextParam = params.get("next") ?? "";
const nextTarget =
	nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/";

const state = {
	username: queryUsername,
	password: queryPassword,
	busy: false,
	error: false,
};

// Enabled OAuth providers (the server returns none when unconfigured) —
// one "Continue with …" button per provider on the sign-in card.
const providers: string[] = [];
(async () => {
	try {
		const body = await apiJson<{ providers?: string[] }>("/auth/providers");
		if (Array.isArray(body.providers)) providers.push(...body.providers);
	} catch {
		/* OAuth unconfigured or the probe failed — no buttons, passwords only */
	}
	m.redraw();
})();

/** POST the credentials to /api/login; on success the server sets the
 * session cookie and we return to the original route (or the device list). */
async function attemptLogin(): Promise<void> {
	if (state.busy) return;
	state.busy = true;
	state.error = false;
	m.redraw();
	try {
		await apiJson("/api/login", {
			body: { username: state.username, password: state.password },
		});
		location.replace(nextTarget);
	} catch {
		state.error = true;
	} finally {
		state.busy = false;
		m.redraw();
	}
}

const App: m.Component = {
	view: () => (
		<div class="login-page">
			<Card>
				<img class="login-logo" src={logoUrl} alt="Ctrl-IRL" />
				<LoginForm
					state={state}
					onSubmit={() => void attemptLogin()}
					registered={registered}
					providers={providers}
					oauthError={oauthError}
				/>
				<div class="login-alt">
					<a href="/register">{t("login.register")}</a>
				</div>
			</Card>
			<Footer />
		</div>
	),
};

void mountPage(() => t("login.title"), App);
// Redraw once the catalogs land so the first paint is already translated
void i18nReady.then(() => m.redraw());

// Sign in straight away when both credentials were provided via querystring.
if (queryUsername && queryPassword) void attemptLogin();
