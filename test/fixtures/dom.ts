import { Window as HappyWindow } from "happy-dom";

export type TestWindow = Window & typeof globalThis;

/** Happy DOM has no ResizeObserver, and the chart components size themselves
 * from one: a no-op stands in for the layout observation. */
class ResizeObserverStub {
	observe(): void {}
	unobserve(): void {}
	disconnect(): void {}
}

export function installDom(): { window: TestWindow; restore: () => void } {
	// Happy DOM implements the browser APIs used by Mithril but ships separate
	// types. Keep that mismatch at the test boundary, not in every DOM query.
	const window = new HappyWindow() as unknown as TestWindow;
	const globals = globalThis as Record<string, unknown>;
	const overrides = {
		window,
		document: window.document,
		navigator: window.navigator,
		HTMLElement: window.HTMLElement,
		Element: window.Element,
		Node: window.Node,
		getComputedStyle: window.getComputedStyle.bind(window),
		requestAnimationFrame: window.requestAnimationFrame.bind(window),
		cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
		ResizeObserver: ResizeObserverStub,
	};
	const previous = Object.keys(overrides).map(
		(key) => [key, globals[key]] as const,
	);
	Object.assign(globals, overrides);
	return {
		window,
		restore() {
			for (const [key, value] of previous) globals[key] = value;
		},
	};
}
