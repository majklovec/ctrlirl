/*
 * Requests relayed to a device: each is sent under a server-made id, and the
 * device's response travels back to the socket that asked under the id that
 * socket used. A request the device does not answer in time fails with a 504.
 */
import type { Socket } from "../../../core/runtime";
import type { Device } from "./device";

// Default forward timeout for a request relayed to a device. A flapping device
// link loses forwarded requests; fail before the client's 30 s default so the
// page surfaces the error and retries promptly.
const REQUEST_TIMEOUT_MS = 20_000;
// A caller (e.g. a 3GPP network scan, whose worst case is ~12 min) may ask the
// proxy to wait longer by carrying a `timeoutMs` on the request. Cap it at the
// 15 min the frontend budgets so the proxy never cuts a call off before the
// client would, while a single slow call still cannot pin a slot indefinitely.
const MAX_REQUEST_TIMEOUT_MS = 15 * 60 * 1000;

/** A relayed request that is waiting for its device. */
export interface Pending {
	deviceId: string;
	/** The socket that asked: a viewer, or the device that made the request. */
	viewer: Socket;
	clientId: unknown;
	method: string;
	timer: ReturnType<typeof setTimeout>;
}

export const errorResponse = (
	id: unknown,
	method: string,
	error: string,
	code: number,
) =>
	JSON.stringify({
		type: "response",
		id,
		method,
		ok: false,
		error,
		code,
	});

export function sendToViewer(viewer: Socket, msg: string): void {
	if (viewer.readyState === WebSocket.OPEN) viewer.send(msg);
}

export function createRequestRelay() {
	const pending = new Map<number, Pending>();
	let nextRequestId = 1;

	return {
		/** Send the request to the device and remember who asked. */
		forward(
			device: Device,
			deviceSocket: Socket,
			viewer: Socket,
			clientId: unknown,
			method: string,
			params: unknown,
			/** How long to wait for the device to answer. Defaults to the 20 s
			 * flapping-link guard; a long-running call (e.g. a 3GPP scan) may carry
			 * a larger `timeoutMs` on the request. */
			timeoutMs?: number,
		): void {
			const timeout =
				typeof timeoutMs === "number" &&
				Number.isFinite(timeoutMs) &&
				timeoutMs > 0
					? Math.min(timeoutMs, MAX_REQUEST_TIMEOUT_MS)
					: REQUEST_TIMEOUT_MS;
			const sid = nextRequestId++;
			const timer = setTimeout(() => {
				pending.delete(sid);
				sendToViewer(
					viewer,
					errorResponse(clientId, method, "device did not respond", 504),
				);
			}, timeout);
			pending.set(sid, {
				deviceId: device.id,
				viewer,
				clientId,
				method,
				timer,
			});
			deviceSocket.send(JSON.stringify({ id: sid, method, params }));
		},

		/** The request a device's response answers, no longer pending;
		 * `undefined` for an unknown id or a request sent to another device. */
		settle(device: Device, sid: number): Pending | undefined {
			const p = pending.get(sid);
			if (!p || p.deviceId !== device.id) return undefined;
			clearTimeout(p.timer);
			pending.delete(sid);
			return p;
		},

		/** Drop the pending requests that match; with `notify`, tell each
		 * asker why. */
		fail(
			predicate: (p: Pending) => boolean,
			error: string,
			code: number,
			notify = true,
		): void {
			for (const [sid, p] of pending) {
				if (!predicate(p)) continue;
				clearTimeout(p.timer);
				pending.delete(sid);
				if (notify)
					sendToViewer(
						p.viewer,
						errorResponse(p.clientId, p.method, error, code),
					);
			}
		},
	};
}
