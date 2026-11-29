/** Serialize the common websocket event envelope. */
export function serializeEventFrame(event: string, data: unknown): string {
	return JSON.stringify({ type: "event", event, data });
}
