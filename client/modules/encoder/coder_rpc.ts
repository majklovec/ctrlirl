/*
 * Minimal JSON-RPC 2.0 client for ctrlirl-coder's shared HTTP API
 * (`POST http://<api>/rpc`; wire format in ctrlirl-coder's RPC.md). The API
 * only exists while the encoder process runs, so every call degrades to
 * `undefined` instead of failing.
 */
import { CODER_API } from "./config";

const FETCH_TIMEOUT_MS = 800;
const VERSION_RETRY_ATTEMPTS = 10;
const VERSION_RETRY_DELAY_MS = 250;

interface CoderRpcResponse {
	result?: unknown;
	error?: { code: number; message: string };
}

/** One JSON-RPC 2.0 call to the encoder's API; `undefined` when unreachable. */
export async function coderRpc<T>(method: string): Promise<T | undefined> {
	if (!CODER_API) return undefined;
	try {
		const res = await fetch(`http://${CODER_API}/rpc`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
		});
		if (!res.ok) return undefined;
		const body = (await res.json()) as CoderRpcResponse;
		return body.error ? undefined : (body.result as T | undefined);
	} catch {
		return undefined;
	}
}

/**
 * The running encoder's version (`system.version`, e.g. `"1.7.1"`). Retried,
 * because a freshly started process needs a moment before its API listens.
 */
export async function coderVersion(): Promise<string | undefined> {
	for (let attempt = 0; attempt < VERSION_RETRY_ATTEMPTS; ++attempt) {
		const version = await coderRpc<string>("system.version");
		if (version) return version;
		if (attempt + 1 < VERSION_RETRY_ATTEMPTS)
			await Bun.sleep(VERSION_RETRY_DELAY_MS);
	}
	return undefined;
}
