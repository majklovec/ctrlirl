import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createAuth } from "../server/core/auth/auth";
import { dashboards as dashboardsTable } from "../server/core/schema";
import { createDashboards } from "../server/pages/dashboards/backend/registry";
import { createProjects } from "../server/pages/projects/backend/registry";
import { destroyWidgetHub } from "../shared/registry";

function request(path: string, body?: unknown, cookie?: string): Request {
    return new Request(`http://localhost${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
            "content-type": "application/json",
            ...(cookie ? { cookie } : {}),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

describe("control-server domain contracts", () => {
    let auth: Awaited<ReturnType<typeof createAuth>>;
    let dashboards: ReturnType<typeof createDashboards>;
    let projects: ReturnType<typeof createProjects>;
    const published: { topic: string; message: string }[] = [];

    beforeAll(async () => {
        auth = await createAuth({ noAuth: false, databaseFile: ":memory:" });
        dashboards = createDashboards({
            db: auth.db,
            databaseFile: ":memory:",
            publish: (topic, message) => published.push({ topic, message }),
            ownsDevice: (id, owner) => id === "relay" && owner === "alice",
        });
        // Device tokens are project-scoped; the projects store owns them.
        projects = createProjects(auth.db);
    });

    afterAll(() => {
        destroyWidgetHub();
        auth.db?.$client.close();
    });

    test("keeps bootstrap, invitations, sessions and token ownership scoped", async () => {
        const registered = await auth.registerResponse(
            request("/api/register", {
                username: "alice",
                password: "password-alice",
            }),
        );
        expect(registered.status).toBe(201);
        expect(await registered.json()).toEqual({
            ok: true,
            user: "alice",
            admin: true,
        });
        const denied = await auth.registerResponse(
            request("/api/register", {
                username: "bob",
                password: "password-bob",
            }),
        );
        expect(denied.status).toBe(403);
        expect(await denied.json()).toEqual({
            ok: false,
            error: "Invitation code required",
        });

        const login = await auth.loginResponse(
            request("/api/login", {
                username: "alice",
                password: "password-alice",
            }),
        );
        expect(login.status).toBe(200);
        const cookie = login.headers.get("set-cookie")?.split(";")[0];
        expect(cookie).toBeDefined();
        expect(login.headers.get("set-cookie")).toContain(
            "; Path=/; HttpOnly; SameSite=Lax",
        );
        const session = request("/api/profile", undefined, cookie);
        expect(auth.userFromRequest(session)).toBe("alice");

        const invitation = auth.createInvitationResponse(session);
        expect(invitation.status).toBe(201);
        const { code } = await invitation.json();
        const invited = await auth.registerResponse(
            request("/api/register", {
                username: "bob",
                password: "password-bob",
                invite: code,
            }),
        );
        expect(invited.status).toBe(201);
        expect(await invited.json()).toEqual({
            ok: true,
            user: "bob",
            admin: false,
        });
        const reused = await auth.registerResponse(
            request("/api/register", {
                username: "carol",
                password: "password-carol",
                invite: code,
            }),
        );
        expect(reused.status).toBe(403);
        expect(await reused.json()).toEqual({
            ok: false,
            error: "Invitation already used",
        });

        // No auto-created Personal project exists: alice's project is created
        // explicitly so the token has a project to bind to.
        const aliceProject = projects.create("alice", "Alice project").id;
        const token = projects.createToken("alice", aliceProject);
        expect(auth.userForToken(token.token)).toBe("alice");
        // A foreign owner/editor cannot delete a token that is not theirs:
        // bob has no role in alice's project, so the delete 404s.
        expect(() => projects.removeToken("bob", aliceProject, String(token.id))).toThrow();
        expect(auth.userForToken(token.token)).toBe("alice");
        projects.removeToken("alice", aliceProject, String(token.id));
        expect(auth.userForToken(token.token)).toBeNull();
        const logout = auth.logoutResponse(session);
        expect(logout.headers.get("set-cookie")).toBe(
            "srtla_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0",
        );
        expect(auth.userFromRequest(session)).toBeNull();
    });

    test("keeps dashboard validation errors in 200 bodies and conflicts as 409", async () => {
        const call = (
            method: string,
            path: string,
            body?: unknown,
            user = "alice",
        ) => {
            const req = new Request(`http://localhost${path}`, {
                method,
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            return dashboards.dashApi(req, new URL(req.url), user);
        };
        const unavailable = await call("POST", "/api/dashboards", {
            name: "Unavailable",
            widgets: [{ type: "modems", deviceId: "other" }],
        });
        expect(unavailable.status).toBe(200);
        expect(await unavailable.json()).toEqual({
            ok: false,
            error: "Device not available: other",
            code: 400,
        });

        const created = await call("POST", "/api/dashboards", {
            name: " Operations ",
            widgets: [{ id: "widget", type: "modems", deviceId: "relay" }],
        });
        expect(created.status).toBe(201);
        const { dashboard } = await created.json();
        expect(dashboard).toMatchObject({
            project: "alice",
            name: "Operations",
            version: 1,
            columns: 12,
            widgets: [
                {
                    id: "widget",
                    deviceId: "relay",
                    type: "modems",
                    name: "modems",
                    x: 0,
                    y: 0,
                    w: 4,
                    h: 4,
                    visible: false,
                },
            ],
        });
        expect(published.at(-1)?.topic).toBe("dashboards:alice");
        expect(JSON.parse(published.at(-1)?.message ?? "null")).toEqual({
            type: "event",
            event: "dashboards.changed",
            data: dashboard,
        });
        expect(dashboards.dashboardsFor("bob")).toEqual([]);
        const path = `/api/dashboards/${dashboard.id}`;
        const foreign = await call("GET", path, undefined, "bob");
        expect(foreign.status).toBe(200);
        expect(await foreign.json()).toEqual({
            ok: false,
            error: "Unknown dashboard",
            code: 404,
        });
        const conflict = await call("PUT", path, {
            name: "Changed",
            widgets: [],
            version: 0,
        });
        expect(conflict.status).toBe(409);
        expect(await conflict.json()).toEqual({
            ok: false,
            error: "version conflict",
            current: dashboard,
        });
        expect(
            auth?.db
                ?.select({
                    name: dashboardsTable.name,
                    version: dashboardsTable.version,
                })
                .from(dashboardsTable)
                .where(eq(dashboardsTable.name, "Operations"))
                .get(),
        ).toEqual({ name: "Operations", version: 1 });
        const removed = await call("DELETE", path);
        expect(await removed.json()).toEqual({ ok: true, dashboards: [] });
        expect(JSON.parse(published.at(-1)?.message ?? "null")).toEqual({
            type: "event",
            event: "dashboards.changed",
            data: { id: dashboard.id, deleted: true },
        });
    });

    test("duplicate clones a dashboard under a fresh id and name", async () => {
        const call = (method: string, path: string, body?: unknown) => {
            const req = new Request(`http://localhost${path}`, {
                method,
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            return dashboards.dashApi(req, new URL(req.url), "alice");
        };
        const created = await call("POST", "/api/dashboards", {
            name: "Source",
            widgets: [{ id: "w1", type: "modems", deviceId: "relay" }],
        });
        expect(created.status).toBe(201);
        const { dashboard } = await created.json();

        // Only POST duplicates
        const wrongMethod = await call(
            "GET",
            `/api/dashboards/${dashboard.id}/duplicate`,
        );
        expect(await wrongMethod.json()).toEqual({
            ok: false,
            error: "Method not allowed",
            code: 405,
        });
        // An unknown dashboard's duplicate 404s
        const missing = await call("POST", "/api/dashboards/nope/duplicate");
        expect(missing.status).toBe(200);
        expect(await missing.json()).toEqual({
            ok: false,
            error: "Unknown dashboard",
            code: 404,
        });

        const dup = await call("POST", `/api/dashboards/${dashboard.id}/duplicate`);
        expect(dup.status).toBe(201);
        const body = (await dup.json()) as {
            dashboard: {
                id: string;
                name: string;
                version: number;
                widgets: { id: string }[];
            };
            dashboards: unknown[];
        };
        expect(body.dashboard.id).not.toBe(dashboard.id);
        expect(body.dashboard.name).toBe("Source (copy)");
        expect(body.dashboard.version).toBe(1);
        expect(body.dashboard.widgets).toEqual([
            expect.objectContaining({ id: "w1", type: "modems" }),
        ]);
        expect(body.dashboards).toHaveLength(2);

        for (const d of [dashboard, body.dashboard])
            await call("DELETE", `/api/dashboards/${d.id}`);
    });

    test("PUT keeps widgets bound to pruned devices, POST stays strict", async () => {
        // relay: owned + exists, other: exists but foreign, gone: pruned.
        const dash = createDashboards({
            db: auth.db,
            databaseFile: ":memory:",
            publish: (topic, message) => published.push({ topic, message }),
            ownsDevice: (id, owner) => id === "relay" && owner === "alice",
            deviceExists: (id) => id === "relay" || id === "other",
        });
        const call = (method: string, path: string, body?: unknown) => {
            const req = new Request(`http://localhost${path}`, {
                method,
                ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
            return dash.dashApi(req, new URL(req.url), "alice");
        };
        {
            const strictPost = await call("POST", "/api/dashboards", {
                name: "Strict",
                widgets: [{ type: "modems", deviceId: "gone" }],
            });
            expect(await strictPost.json()).toEqual({
                ok: false,
                error: "Device not available: gone",
                code: 400,
            });

            const created = await call("POST", "/api/dashboards", {
                name: "Tolerant",
                widgets: [{ id: "w1", type: "modems", deviceId: "relay" }],
            });
            const { dashboard } = await created.json();
            const path = `/api/dashboards/${dashboard.id}`;

            // Pruned device: the save goes through and the binding is kept,
            // so the dashboard is not bricked by a device that was removed.
            const kept = await call("PUT", path, {
                name: "Tolerant",
                widgets: [
                    { id: "w1", type: "modems", deviceId: "relay" },
                    { id: "w2", type: "encoder", deviceId: "gone" },
                ],
                version: dashboard.version,
            });
            expect(kept.status).toBe(200);
            const keptBody = await kept.json();
            expect(keptBody.ok).toBe(true);
            expect(keptBody.dashboard.widgets).toEqual([
                {
                    id: "w1",
                    deviceId: "relay",
                    type: "modems",
                    name: "modems",
                    x: 0,
                    y: 0,
                    w: 4,
                    h: 4,
                    visible: false,
                },
                {
                    id: "w2",
                    deviceId: "gone",
                    type: "encoder",
                    name: "encoder",
                    x: 0,
                    y: 0,
                    w: 6,
                    h: 5,
                    visible: false,
                },
            ]);

            // Foreign device that still exists: rejected on PUT as before.
            const foreign = await call("PUT", path, {
                name: "Tolerant",
                widgets: [{ id: "w1", type: "modems", deviceId: "other" }],
                version: keptBody.dashboard.version,
            });
            expect(await foreign.json()).toEqual({
                ok: false,
                error: "Device not available: other",
                code: 400,
            });

            // And the widget can still be removed in a later save.
            const removed = await call("PUT", path, {
                name: "Tolerant",
                widgets: [],
                version: keptBody.dashboard.version,
            });
            expect((await removed.json()).ok).toBe(true);
            await call("DELETE", path);
        }
    });

    test("preserves no-auth local identity and disabled registration", async () => {
        const local = await createAuth({
            noAuth: true,
            databaseFile: ":memory:",
        });
        expect(local.db).toBeNull();
        expect(local.userFromRequest(request("/api/profile"))).toBe("local");
        expect(local.userForToken(null)).toBe("local");
        const registration = await local.registerResponse(
            request("/api/register", {
                username: "local",
                password: "password-local",
            }),
        );
        expect(registration.status).toBe(403);
        expect(await registration.json()).toEqual({
            ok: false,
            error: "Registration is disabled",
        });
    });
});
