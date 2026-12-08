/*
 * The dashboards page module. Depends on the devices page: the store
 * validates dashboard widgets against the device registry (ownsDevice /
 * deviceExists / deviceStatus), reached through the "devices" capability.
 */
import { Elysia } from "elysia";
import type {
	PageModule,
	PageServices,
	ProjectChannels,
} from "../../core/contracts";
import type { createDevices } from "../devices/backend/registry";
import { createDashboards } from "./backend/registry";
import { mountDashboardRoutes } from "./backend/routes";
import menu from "./frontend/menu";

type Devices = ReturnType<typeof createDevices>;

const routes = new Elysia({ name: "page-dashboards" });

export default {
    id: "dashboards",
    dependencies: ["devices", "projects"],
    menu,
    backend: {
        routes,
        init: async (s: PageServices) => {
            const devices = s.capabilities.require<Devices>("devices");
            const dashboards = createDashboards({
                db: s.db,
                databaseFile: s.config.databaseFile,
                publish: s.publish,
                ownsDevice: (id, project) => devices.ownsDevice(id, project),
                deviceExists: (id) => !!devices.getDevice(id),
                deviceStatus: (id) => devices.getDevice(id)?.status,
                // The channel widgets' data sources: the projects' global
                // channel definitions (contract: core/contracts.ts).
                projectChannels:
                    s.capabilities.require<ProjectChannels>("projectChannels"),
            });
            s.capabilities.provide("dashboards", dashboards);
            mountDashboardRoutes(routes, s, dashboards);
        },
    },
    frontend: {
        pages: [
            "dashboard_list",
            "dashboard_add",
            "dashboard_view",
            "dashboard_update",
        ],
    },
} satisfies PageModule;
