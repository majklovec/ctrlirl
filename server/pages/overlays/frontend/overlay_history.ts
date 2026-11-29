import type { OverlayElement } from "../overlay";

export interface HistEntry {
	overlayId: string;
	elements: OverlayElement[];
}

interface History {
	past: HistEntry[];
	future: HistEntry[];
}

const HISTORY_LIMIT = 100;

function capture(overlayId: string, elements: OverlayElement[]): HistEntry {
	// Scene elements are JSON data; use the same representation as persistence.
	return { overlayId, elements: JSON.parse(JSON.stringify(elements)) };
}

export function recordSnapshot(
	history: History,
	overlayId: string,
	elements: OverlayElement[],
): void {
	history.past.push(capture(overlayId, elements));
	if (history.past.length > HISTORY_LIMIT) history.past.shift();
	history.future = [];
}

export function stepHistory(
	from: HistEntry[],
	to: HistEntry[],
	overlayId: string | null,
	elements: OverlayElement[],
): OverlayElement[] | undefined {
	const entry = from.pop();
	if (!entry) return undefined;
	to.push(capture(overlayId ?? "", elements));
	return entry.overlayId === overlayId ? entry.elements : undefined;
}
