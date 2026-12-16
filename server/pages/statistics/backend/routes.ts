/*
 * The statistics page's routes: the page HTML route and the read APIs.
 * `GET /api/statistics` takes `from`/`to` (epoch ms or ISO 8601) and returns
 * the repository-derived payload; `GET /api/statistics/calendar` takes an
 * optional `year` and returns the streaming-calendar payload. Both resolve
 * the request's project (`?project=` else Personal) and read its channels
 * from the project-global channel definitions (the `projectChannels`
 * capability) — syncing the recorder's tracked set with them.
 */

import { definitionSpec } from "@shared/channel_providers/config";
import type { Elysia } from "elysia";
import { apiGuard } from "../../../core/api";
import {
    authenticatedHandler,
    authenticatedPage,
} from "../../../core/auth/authenticated";
import type {
    PageServices,
    ProjectAccess,
    ProjectChannels,
} from "../../../core/contracts";
import { READ_ROLES, scopedProject } from "../../../core/project_scope";
import type { StatisticsStore } from "./store";

function parseTime(value: string | null): number | null {
    if (value === null || value.trim() === "") return null;
    const asNumber = Number(value);
    if (Number.isFinite(asNumber)) return Math.floor(asNumber);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
}

export function mountStatisticsRoutes(
    routes: Elysia,
    s: PageServices,
    store: StatisticsStore,
): void {
    const { auth, capabilities, frontend } = s;
    const access = capabilities.require<ProjectAccess>("projectAccess");
    const projectChannels =
        capabilities.require<ProjectChannels>("projectChannels");

    /** The request's project's channel definitions as provider specs
     * (`<platform>:<channel>`), with the recorder synced to that set. */
    const channelsOf = (projectId: string): string[] => {
        const specs = projectChannels.list(projectId).map(definitionSpec);
        store.sync(specs);
        return specs;
    };

    routes.get("/statistics/", authenticatedPage(auth, frontend, "statistics"));

    routes.get(
        "/api/statistics",
        authenticatedHandler(auth, (request, user) =>
            apiGuard(() => {
                const url = new URL(request.url);
                const projectId = scopedProject(access, url, user, READ_ROLES);
                const channels = channelsOf(projectId);
                const to = parseTime(url.searchParams.get("to")) ?? Date.now();
                const from =
                    parseTime(url.searchParams.get("from")) ??
                    to - 60 * 60 * 1000;
                if (from >= to)
                    return Response.json(
                        {
                            ok: false,
                            error: "from must be before to",
                            code: 400,
                        },
                        { status: 400 },
                    );
                return Response.json(store.payload(channels, { from, to }));
            }),
        ),
    );

    routes.get(
        "/api/statistics/calendar",
        authenticatedHandler(auth, (request, user) =>
            apiGuard(() => {
                const url = new URL(request.url);
                const projectId = scopedProject(access, url, user, READ_ROLES);
                const channels = channelsOf(projectId);
                const yearParam = Number(url.searchParams.get("year"));
                const year = Number.isInteger(yearParam)
                    ? yearParam
                    : new Date().getFullYear();
                return Response.json(store.calendarPayload(channels, year));
            }),
        ),
    );
}
