/*
 * The overlay editor's REST API (`/api/overlays…`, cookie auth): one handler
 * per resource over the registry. A refusal is an `ApiError`, answered with
 * its code as the status; anything else thrown is a 500.
 */

import { randomUUID } from "node:crypto";
import { ApiError } from "../../../../shared/params";
import { isPlainObject as isRecord } from "../../../../shared/util";
import {
	migrateOverlayBlob,
	OVERLAY_LIMITS,
	type Overlay,
	parseCanvasInput,
	parseElementInput,
	parseOverlayInput,
	parseVariableValueInput,
	type Variable,
} from "../overlay";
import type { OverlayRegistry } from "./registry_store";

const API_PATH_RE =
	/^\/api\/overlays(\/([\w.-]{1,64})(?:\/(variables|canvas|elements|duplicate|export)(?:\/([\w.-]{1,64})?)?)?)?$/;
const NAME_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const VALID_TYPES: Variable["type"][] = [
	"string",
	"number",
	"boolean",
	"color",
];

const refusal = (error: string, code: number): Response =>
	Response.json({ ok: false, error, code }, { status: code });
const notAllowed = (): Response => refusal("Method not allowed", 405);

/** The value a new variable of `type` starts with. */
const initialValue = (type: Variable["type"]): Variable["value"] =>
	type === "number"
		? 0
		: type === "boolean"
			? false
			: type === "color"
				? "#ffffff"
				: "";

export function createOverlayApi(registry: OverlayRegistry) {
	const {
		overlaysFor,
		storeWithOwner,
		addOverlay,
		requireRoom,
		publishChange,
	} = registry;

	/** `POST /api/overlays/import`: a new overlay from an exported file (the
	 * raw overlay blob), validated and migrated like a stored one. */
	async function importOverlay(req: Request, project: string) {
		if (req.method !== "POST") return notAllowed();
		requireRoom(project);
		let raw: unknown;
		try {
			raw = await req.json();
		} catch {
			throw new ApiError("body must be valid JSON");
		}
		let overlay: Overlay;
		try {
			({ overlay } = migrateOverlayBlob(raw));
		} catch (e) {
			throw new ApiError(
				e instanceof Error ? e.message : "not a valid overlay file",
			);
		}
		// a fresh overlay: its own id, no server-managed rev
		const store = addOverlay(project, { ...overlay, rev: undefined });
		return Response.json(
			{ ok: true, id: store.id, overlay: store.overlay },
			{ status: 201 },
		);
	}

	/** `/api/overlays`: the project's list rows, and the create. */
	async function collection(req: Request, project: string) {
		if (req.method === "GET")
			return Response.json({ ok: true, overlays: overlaysFor(project) });
		if (req.method !== "POST") return notAllowed();
		const body = (await req.json().catch(() => ({}))) as { name?: unknown };
		const name =
			typeof body.name === "string" && body.name.trim()
				? body.name.trim().slice(0, OVERLAY_LIMITS.nameMax)
				: "Overlay";
		const store = registry.createOverlay(project, name);
		return Response.json(
			{ ok: true, id: store.id, overlay: store.overlay },
			{ status: 201 },
		);
	}

	/** `/api/overlays/:id`: read, patch (name and/or elements) or delete. */
	async function overlay(req: Request, project: string, id: string) {
		if (req.method === "GET") {
			const store = storeWithOwner(project, id);
			return Response.json({
				ok: true,
				id: store.id,
				overlay: store.overlay,
			});
		}
		if (req.method === "PUT") {
			const body = (await req.json()) as {
				name?: unknown;
				elements?: unknown;
			};
			const patch = parseOverlayInput(body);
			if (body.name !== undefined && !patch.name)
				throw new ApiError("overlay name is empty");
			const store = registry.patchOverlay(project, id, patch);
			return Response.json({ ok: true, overlay: store.overlay });
		}
		if (req.method === "DELETE") {
			registry.removeOverlay(project, id);
			return Response.json({ ok: true });
		}
		return notAllowed();
	}

	/** `POST /api/overlays/:id/duplicate`: a fresh overlay from a copy of the
	 * source, renamed, without its server-managed rev. */
	function duplicate(req: Request, project: string, id: string) {
		if (req.method !== "POST") return notAllowed();
		requireRoom(project);
		const source = storeWithOwner(project, id);
		const copy = JSON.parse(JSON.stringify(source.overlay)) as Overlay;
		copy.name = `${source.overlay.name} (copy)`.slice(
			0,
			OVERLAY_LIMITS.nameMax,
		);
		copy.rev = undefined;
		registry.revalidate(copy);
		const store = addOverlay(project, copy);
		return Response.json(
			{ ok: true, id: store.id, overlay: store.overlay },
			{ status: 201 },
		);
	}

	/** `GET /api/overlays/:id/export`: the raw overlay blob (the same JSON
	 * the runtime page receives) without the server-managed `rev`, as a
	 * download named after the overlay. */
	function exportOverlay(req: Request, project: string, id: string) {
		if (req.method !== "GET") return notAllowed();
		const store = storeWithOwner(project, id);
		const filename = `${store.overlay.name.replace(/[^\w.-]+/g, "-").slice(0, 80) || "overlay"}.json`;
		return new Response(
			JSON.stringify({ ...store.overlay, rev: undefined }, null, 2),
			{
				status: 200,
				headers: {
					"content-type": "application/json; charset=utf-8",
					"content-disposition": `attachment; filename="${filename}"`,
					"cache-control": "no-store",
				},
			},
		);
	}

	/** `PUT /api/overlays/:id/canvas` */
	async function canvas(req: Request, project: string, id: string) {
		if (req.method !== "PUT") return notAllowed();
		const body = (await req.json()) as { canvas?: unknown };
		const canvas = parseCanvasInput(body.canvas);
		const store = storeWithOwner(project, id);
		store.overlay.canvas = canvas;
		publishChange(store);
		return Response.json({ ok: true, canvas });
	}

	/** `PUT /api/overlays/:id/elements` upserts one element by its id;
	 * `DELETE …/elements/:elementId` removes one. */
	async function elements(
		req: Request,
		project: string,
		id: string,
		elementId: string | undefined,
	) {
		if (req.method === "PUT" && !elementId) {
			const body = (await req.json()) as { element?: unknown };
			if (!isRecord(body.element)) throw new ApiError("element is required");
			const element = parseElementInput(body.element);
			const store = storeWithOwner(project, id);
			// checked up front so a stale binding fails with a 400
			// naming the problem, not a 500 deep in revalidate
			if (
				Object.values(element.bindings ?? {}).some(
					(b) => !store.overlay.variables.some((v) => v.id === b.variableId),
				)
			)
				throw new ApiError("element binds to an unknown variable");
			const i = store.overlay.elements.findIndex((e) => e.id === element.id);
			if (i >= 0) store.overlay.elements[i] = element;
			else store.overlay.elements.push(element);
			registry.bumpRev(store);
			publishChange(store, { listed: true });
			return Response.json({ ok: true, overlay: store.overlay });
		}
		if (req.method === "DELETE" && elementId) {
			const store = storeWithOwner(project, id);
			const i = store.overlay.elements.findIndex((e) => e.id === elementId);
			if (i < 0) throw new ApiError("Unknown element", 404);
			// re-parent children of a deleted group
			store.overlay.elements = store.overlay.elements
				.filter((e) => e.id !== elementId)
				.map((e) => (e.parentId === elementId ? { ...e, parentId: null } : e));
			registry.bumpRev(store);
			publishChange(store, { listed: true });
			return Response.json({ ok: true, overlay: store.overlay });
		}
		return notAllowed();
	}

	/** `POST /api/overlays/:id/variables` */
	async function addVariable(req: Request, project: string, id: string) {
		const body = (await req.json()) as {
			name?: unknown;
			type?: unknown;
			value?: unknown;
		};
		const store = storeWithOwner(project, id);
		if (store.overlay.variables.length >= OVERLAY_LIMITS.variablesMax)
			throw new ApiError("Too many variables");
		const name = typeof body.name === "string" ? body.name.trim() : "";
		if (
			!NAME_RE.test(name) ||
			store.overlay.variables.some((v) => v.name === name)
		)
			throw new ApiError("Variable needs a unique name [a-zA-Z_][a-zA-Z0-9_]*");
		const type: Variable["type"] = VALID_TYPES.includes(
			body.type as Variable["type"],
		)
			? (body.type as Variable["type"])
			: "string";
		const value =
			body.value !== undefined
				? parseVariableValueInput(body.value, {
						id: "",
						name,
						type,
						value: "",
					})
				: initialValue(type);
		const variable: Variable = { id: randomUUID(), name, type, value };
		store.overlay.variables.push(variable);
		publishChange(store);
		return Response.json({ ok: true, variable }, { status: 201 });
	}

	/** `PUT /api/overlays/:id/variables/:variableId` */
	async function updateVariable(
		req: Request,
		project: string,
		id: string,
		variableId: string,
	) {
		const body = (await req.json()) as {
			name?: unknown;
			type?: unknown;
			value?: unknown;
		};
		const store = storeWithOwner(project, id);
		const variable = store.overlay.variables.find((v) => v.id === variableId);
		if (!variable) throw new ApiError("Unknown variable", 404);
		// Applied field by field: a type or value refused below leaves the
		// fields before it changed in memory, unsaved.
		if (body.name !== undefined) {
			const name = typeof body.name === "string" ? body.name.trim() : "";
			if (
				!NAME_RE.test(name) ||
				store.overlay.variables.some(
					(v) => v.name === name && v.id !== variableId,
				)
			)
				throw new ApiError("Invalid or duplicate name");
			variable.name = name;
		}
		if (body.type !== undefined && body.type !== variable.type) {
			if (!VALID_TYPES.includes(body.type as Variable["type"]))
				throw new ApiError("Invalid type");
			variable.type = body.type as Variable["type"];
		}
		if (body.value !== undefined)
			variable.value = parseVariableValueInput(body.value, variable);
		publishChange(store);
		return Response.json({ ok: true, variable });
	}

	/** `DELETE /api/overlays/:id/variables/:variableId`: the bindings to the
	 * variable go with it. */
	function removeVariable(project: string, id: string, variableId: string) {
		const store = storeWithOwner(project, id);
		const before = store.overlay.variables.length;
		store.overlay.variables = store.overlay.variables.filter(
			(v) => v.id !== variableId,
		);
		if (store.overlay.variables.length === before)
			throw new ApiError("Unknown variable", 404);
		for (const e of store.overlay.elements)
			for (const [k, b] of Object.entries(e.bindings))
				if (b.variableId === variableId) delete e.bindings[k];
		publishChange(store);
		return Response.json({ ok: true });
	}

	function variables(
		req: Request,
		project: string,
		id: string,
		variableId: string | undefined,
	) {
		if (req.method === "POST" && !variableId)
			return addVariable(req, project, id);
		if (req.method === "PUT" && variableId)
			return updateVariable(req, project, id, variableId);
		if (req.method === "DELETE" && variableId)
			return removeVariable(project, id, variableId);
		return notAllowed();
	}

	return async function api(
		req: Request,
		url: URL,
		project: string,
	): Promise<Response> {
		try {
			const match = url.pathname.match(API_PATH_RE);
			if (!match) return refusal("Not found", 404);
			const [, , id, sub, subId] = match;
			// The pattern reads `/api/overlays/import` as an overlay id; ids
			// are server-made UUIDs, so the static path is safe to reserve.
			if (id === "import" && !sub) return await importOverlay(req, project);
			if (!id) return await collection(req, project);
			switch (sub) {
				case undefined:
					return await overlay(req, project, id);
				case "duplicate":
					return duplicate(req, project, id);
				case "export":
					return exportOverlay(req, project, id);
				case "canvas":
					return await canvas(req, project, id);
				case "elements":
					return await elements(req, project, id, subId);
				case "variables":
					return await variables(req, project, id, subId);
			}
			return notAllowed();
		} catch (err: unknown) {
			return refusal(
				err instanceof Error ? err.message : "Internal error",
				err instanceof ApiError ? err.code : 500,
			);
		}
	};
}
