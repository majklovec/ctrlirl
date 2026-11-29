/*
 * Small runtime-agnostic helpers shared by the backend and the web UI.
 */

/** Message of an unknown thrown value (never needs to throw itself). */
export function errorMessage(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
}

/** Whether this module is running from Bun's compiled virtual filesystem. */
export function isCompiledBinary(url = import.meta.url): boolean {
    return (
        url.includes("$bunfs") || url.includes("~BUN") || url.includes("%7EBUN")
    );
}

/** Text of a WebSocket / stream message that may arrive as a string already. */
export function textOf(data: unknown): string {
    return typeof data === "string"
        ? data
        : new TextDecoder().decode(data as ArrayBuffer | Uint8Array);
}

/** A parsed JSON object (not an array or scalar), or null when the text is anything else. */
export function parseJsonObject(text: string): Record<string, unknown> | null {
    try {
        const v: unknown = JSON.parse(text);
        return v && typeof v === "object" && !Array.isArray(v)
            ? (v as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

/**
 * Deterministic JSON for the persisted files: 2-space indent, trailing newline,
 * and keys sorted alphabetically at each level (scalar properties first, objects
 * after) so the config file diffs cleanly.
 */
export function stableStringify(value: unknown): string {
    const isObj = (v: unknown) => v !== null && typeof v === "object";
    function fmt(v: unknown, indent: string): string {
        if (!isObj(v)) return JSON.stringify(v) ?? "null";
        const pad = `${indent}  `;
        if (Array.isArray(v)) {
            return v.length
                ? `[\n${v.map((item) => pad + fmt(item, pad)).join(",\n")}\n${indent}]`
                : "[]";
        }
        const obj = v as Record<string, unknown>;
        const keys = Object.keys(obj)
            .filter((k) => obj[k] !== undefined)
            .sort(
                (a, b) =>
                    Number(isObj(obj[a])) - Number(isObj(obj[b])) ||
                    a.localeCompare(b),
            );
        if (!keys.length) return "{}";
        return `{\n${keys.map((k) => `${pad}${JSON.stringify(k)}: ${fmt(obj[k], pad)}`).join(",\n")}\n${indent}}`;
    }
    return `${fmt(value, "")}\n`;
}

/** A non-null, non-array object (the shape deepMerge recurses into). */
export const isPlainObject = (v: unknown): v is Record<string, unknown> =>
    v !== null && typeof v === "object" && !Array.isArray(v);

/** Escape text for insertion into HTML markup. */
export function escapeHtml(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escape text for insertion into a quoted HTML attribute. */
export function escapeHtmlAttribute(text: string): string {
    return escapeHtml(text).replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

/** Wait for the given number of milliseconds. */
export const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Recursively merge `patch` over `base` (plain objects only; arrays and
 * scalars are replaced). Returns a new object; neither input is mutated.
 */
export function deepMerge<T extends Record<string, unknown>>(
    base: T,
    patch: Record<string, unknown> | undefined,
): T {
    const out: Record<string, unknown> = { ...base };
    for (const [key, value] of Object.entries(patch ?? {})) {
        const prev = out[key];
        out[key] =
            isPlainObject(prev) && isPlainObject(value)
                ? deepMerge(prev, value)
                : value;
    }
    return out as T;
}

/** URL with credentials and query removed, for logging; invalid input comes back unchanged. */
export function scrubUrl(url: string): string {
    try {
        const u = new URL(url);
        u.username = u.password = "";
        u.search = "";
        return u.toString();
    } catch {
        return url;
    }
}

/**
 * Reads a byte stream line by line (UTF-8, trimmed, blank lines skipped). The
 * generator finishes when the stream closes; returning early abandons it.
 */
export async function* readLines(
    stream: ReadableStream<Uint8Array>,
): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of stream) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop()!;
        for (const line of lines) if (line.trim()) yield line.trim();
    }
    if (buffer.trim()) yield buffer.trim();
}
