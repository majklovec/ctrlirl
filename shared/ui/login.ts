/*
 * The sign-in page flow shared by the control server (server/shell/login.tsx)
 * and the device client (client/frontend/signin.tsx): POST the credentials,
 * let the server set the session cookie, then land on the target page. Both
 * pages keep their own extras (OAuth providers, querystring prefill, the
 * registration link) around this one submit handler.
 */

import m from "mithril";
import { apiJson } from "@shared/ui/api_client";
import type { LoginFormState } from "@shared/ui/components/login_form";

/** POST the credentials to the login endpoint; on success the server sets
 * the session cookie and we land on `target`. A rejected submit flips
 * `state.error`; while a request is in flight a second submit is dropped. */
export async function submitLogin(
	state: LoginFormState,
	loginUrl: string,
	target: string,
): Promise<void> {
	if (state.busy) return;
	state.busy = true;
	state.error = false;
	m.redraw();
	try {
		await apiJson(loginUrl, {
			body: { username: state.username, password: state.password },
		});
		location.replace(target);
	} catch {
		state.error = true;
	} finally {
		state.busy = false;
		m.redraw();
	}
}
