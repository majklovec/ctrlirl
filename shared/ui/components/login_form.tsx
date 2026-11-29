import m from "mithril";
import { LanguageSelect, t } from "../i18n";
import type { MithrilJSXComponent } from "../jsx";
import { Field, Input } from "./form";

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
}

const LoginFormComponent: m.Component<LoginFormAttrs> = {
	view: ({ attrs: { state, onSubmit, registered } }) => (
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
		</>
	),
};

export const LoginForm =
	LoginFormComponent as MithrilJSXComponent<LoginFormAttrs>;
