/*
 * The 500ms redraw tick the time-driven overlay widgets (rotating lower
 * third, sliding socials) run on: one shared interval so their box
 * components stop repeating the same oncreate/onremove pair.
 */
import m from "mithril";

/** State a ticking component keeps between redraws. */
export interface TickState {
	/** Last tick's timestamp (stamped by `startTicks`, advanced on each tick). */
	now: number;
	/** The interval handle (set by `startTicks`, cleared by `stopTicks`). */
	timer: ReturnType<typeof setInterval>;
}

const TICK_MS = 500;

/** Start the shared tick: stamps `state.now` and re-renders every 500ms. */
export const startTicks = (state: TickState): void => {
	state.now = Date.now();
	state.timer = setInterval(() => {
		state.now = Date.now();
		m.redraw();
	}, TICK_MS);
};

/** Clear the tick started by `startTicks`. */
export const stopTicks = (state: TickState): void => {
	clearInterval(state.timer);
};
