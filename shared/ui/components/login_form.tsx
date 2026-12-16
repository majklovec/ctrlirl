import m from "mithril";
import { LanguageSelect, t } from "@shared/ui/i18n";
import type { MithrilJSXComponent } from "../jsx";
import { Field, Input } from "@shared/ui/components/form";

export interface LoginFormState {
	username: string;
	password: string;
	busy: boolean;
	error: boolean;
}

export interface LoginFormAttrs {
	state: LoginFormState;
	onSubmit: () => void;
	registered?: boolean;
	/** Enabled OAuth providers (e.g. `["google", "twitch"]`) — one button each. */
	providers?: string[];
	/** True when the last OAuth sign-in failed (bounced back with `?oauth_error=`). */
	oauthError?: boolean;
}

/** `login.oauth.<id>` i18n keys: provider id -> "Continue with …". */
const OAUTH_PROVIDER_LABEL_KEYS = {
	google: "login.oauth.google",
	twitch: "login.oauth.twitch",
	kick: "login.oauth.kick",
	apple: "login.oauth.apple",
} as const;

const LoginFormComponent: m.Component<LoginFormAttrs> = {
	view: ({ attrs: { state, onSubmit, registered, providers, oauthError } }) => (
		<>
			<div class="login-head">
				<h2>{t("login.title")}</h2>
				<LanguageSelect />
			</div>
			<form
				onsubmit={(event: Event) => {
					event.preventDefault();
					onSubmit();
				}}
			>
				<Field
					label={t("login.username")}
					control={
						<Input
							target={state}
							prop="username"
							autocomplete="username"
							autofocus
							disabled={state.busy}
						/>
					}
				/>
				<Field
					label={t("login.password")}
					control={
						<Input
							target={state}
							prop="password"
							type="password"
							autocomplete="current-password"
							disabled={state.busy}
						/>
					}
				/>
				<div class="actions">
					<button type="submit" disabled={state.busy}>
						{t("login.submit")}
					</button>
				</div>
				{registered ? <p class="ok">{t("login.registered")}</p> : null}
				{state.error ? <p class="error">{t("login.error")}</p> : null}
			</form>
			{providers && providers.length > 0 ? (
				<div class="login-oauth">
					<div class="login-oauth-divider">
						<span>{t("login.oauth.divider")}</span>
					</div>
					{providers
						.filter(
							(p): p is keyof typeof OAUTH_PROVIDER_LABEL_KEYS =>
								p in OAUTH_PROVIDER_LABEL_KEYS,
						)
						.map((id) => (
							<a
								class="login-oauth-button"
								href={`/auth/${id}`}
								aria-label={t(OAUTH_PROVIDER_LABEL_KEYS[id])}
							>
								{t(OAUTH_PROVIDER_LABEL_KEYS[id])}
							</a>
						))}
					{oauthError ? <p class="error">{t("login.oauth.error")}</p> : null}
				</div>
			) : null}
		</>
	),
};

export const LoginForm =
	LoginFormComponent as MithrilJSXComponent<LoginFormAttrs>;
