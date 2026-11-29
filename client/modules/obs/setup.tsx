import { Field, Input } from "@ui/components/";
import { t } from "@ui/i18n";
// biome-ignore lint/correctness/noUnusedImports: Mithril JSX factory
import m from "mithril";
import type { ModuleSetupStep } from "../../../shared/contracts/frontend_module";
import { attemptedSteps } from "../../../shared/setup_progress";

const setupFields = {
	obsUrl: "ws://127.0.0.1:4455",
	obsPassword: "",
};
let setupFieldsInitialized = false;

function isObsUrl(value: string): boolean {
	try {
		const url = new URL(value.trim());
		return (
			(url.protocol === "ws:" || url.protocol === "wss:") && url.hostname !== ""
		);
	} catch {
		return false;
	}
}

export default [
	{
		id: "obs",
		title: "set.obs",
		subtitle: "set.obs_desc",
		isValid: () => isObsUrl(setupFields.obsUrl),
		render(_role, info) {
			if (!setupFieldsInitialized) {
				if (typeof info.obsUrl === "string") setupFields.obsUrl = info.obsUrl;
				setupFieldsInitialized = true;
			}
			return (
				<>
					<Field
						label={t("set.obs_url")}
						required={true}
						invalid={attemptedSteps.has("obs") && !isObsUrl(setupFields.obsUrl)}
						control={
							<Input
								target={setupFields}
								prop="obsUrl"
								placeholder="ws://127.0.0.1:4455"
								required={true}
							/>
						}
					/>
					<Field
						label={t("set.obs_password")}
						control={
							<Input
								target={setupFields}
								prop="obsPassword"
								type="password"
								autocomplete="off"
							/>
						}
					/>
				</>
			);
		},
		config() {
			return {
				obsUrl: setupFields.obsUrl.trim(),
				...(setupFields.obsPassword
					? { obsPassword: setupFields.obsPassword }
					: {}),
			};
		},
	},
] satisfies readonly ModuleSetupStep[];
