/* Device sign-in page: exchanges the username + password registered in the
 * setup wizard for the session cookie, then lands on the main page. */

import { Card, LoginForm } from "@ui/components/";
import { i18nReady, t } from "@ui/i18n";
import { submitLogin } from "@ui/login";
import { mountPage } from "@ui/util";
import m from "mithril";
import logoUrl from "../../shared/assets/img/logo-ctrlirl.png";

const state = {
	username: "",
	password: "",
	busy: false,
	error: false,
};

/** POST the credentials to /login; on success the server sets the
 * session cookie and we land on the main page. */
async function attemptLogin(): Promise<void> {
	await submitLogin(state, "/login", "/");
}

const App: m.Component = {
	view: () => (
		<div class="login-page">
			<Card>
				<img class="login-logo" src={logoUrl} alt="Ctrl-IRL" />
				<LoginForm state={state} onSubmit={() => void attemptLogin()} />
			</Card>
		</div>
	),
};

void mountPage(() => t("login.title"), App);
// Redraw once the catalogs land so the first paint is already translated
void i18nReady.then(() => m.redraw());
