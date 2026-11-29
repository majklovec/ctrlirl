import stepsByModule from "../../generated/modules.setup";
import roles from "../../generated/roles";
import type { ModuleSetupStep } from "../../shared/contracts/frontend_module";
import type { Role, RoleDefinition } from "../../shared/contracts/roles";
import { roleEnablesModule } from "../../shared/roles";

/** Only modules enabled by default on the selected role contribute steps. */
export function setupStepsForRole(role: Role): ModuleSetupStep[] {
	const registered: Readonly<Record<string, readonly ModuleSetupStep[]>> =
		stepsByModule;
	return Object.entries(registered).flatMap(([moduleId, steps]) =>
		roleEnablesModule(roles as readonly RoleDefinition[], role, moduleId)
			? steps
			: [],
	);
}
