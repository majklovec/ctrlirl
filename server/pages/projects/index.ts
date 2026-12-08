/*
 * The projects page (TODO/01-projects.md): the general-purpose projects a
 * user owns or is invited into — membership with roles (owner / editor /
 * viewer) and the single-use invite links that share them. Projects are a
 * cross-cutting container (dashboards, devices and overlays scope onto
 * them gradually), so the management UI lives here, next to the store the
 * invite links and the project selector (the shell nav) both talk to.
 */
import { Elysia } from "elysia";
import { ApiError } from "../../../shared/params";
import type {
    PageModule,
    PageServices,
    ProjectAccess,
    ProjectChannels,
} from "../../core/contracts";
import { LOCAL_PROJECT_ID } from "../../core/runtime";
import { createProjects } from "./backend/registry";
import { mountProjectRoutes } from "./backend/routes";
import menu from "./frontend/menu";

const routes = new Elysia({ name: "page-projects" });

export default {
    id: "projects",
    menu,
    backend: {
        routes,
        init: async (s: PageServices) => {
            const projects = createProjects(s.db);
            // The authorization surface every project-scoped page pulls from
            // this capability (contract: core/contracts.ts `ProjectAccess`).
            // Params are explicit so the capability contract remains clear at
            // the point where it is registered.
            // No-auth mode has a single local actor: the guard is a no-op and
            // everything lives in the local project (no membership tables).
            const access: ProjectAccess = s.db
                ? {
                      role: (user: string, projectId: string) =>
                          projects.role(user, projectId),
                      requireRole: (
                          user: string,
                          projectId: string,
                          allowed: readonly ("owner" | "editor" | "viewer")[],
                      ) => projects.requireRole(user, projectId, allowed),
                      personalProjectId: (user: string) =>
                          projects.personalProjectId(user),
                  }
                : {
                      role: () => "owner",
                      requireRole: () => "owner",
                      personalProjectId: () => LOCAL_PROJECT_ID,
                  };
            s.capabilities.provide("projectAccess", access);
            // The per-project channel definitions every channel consumer
            // (dashboard channel widgets, overlay chat) reads from.
            // No-auth mode has no database, so channels are simply empty.
            const channelStore: ProjectChannels = s.db
                ? {
                      list: (projectId: string) => projects.channels(projectId),
                      set: (actor: string, projectId: string, channels: unknown) =>
                          projects.setChannels(actor, projectId, channels),
                      onChanged: (cb: (projectIds: string[]) => void) =>
                          projects.onChannelsChanged(cb),
                  }
                : {
                      list: () => [],
                      set: () => {
                          throw new ApiError("Channels unavailable", 503);
                      },
                      onChanged: () => () => {},
                  };
            s.capabilities.provide("projectChannels", channelStore);
            mountProjectRoutes(routes, s, projects);
        },
    },
    frontend: {
        pages: ["projects_list", "projects_view"],
    },
} satisfies PageModule;
