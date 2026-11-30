/*
 * LED module: drive the Pi board LEDs (blue / green) through their sysfs
 * trigger files.
 *
 * - Named states (LED_STATES below) are the stable API; the `led.control`
 *   capability lets encoder / relay mark their phase on start/stop.
 * - Four RPC methods + four dashboard actions for operators.
 * - Purely local: no frontend card. The status fragment shows the live
 *   triggers; `checkDependencies` reports boxes without board LEDs so the
 *   Modules panel can explain why the module is unavailable.
 *
 * Starts cleanly on machines without `/sys/class/leds` (dev boxes, CI): the
 * state application is best-effort and logged, never fatal.
 */
import type {
	BackendModule,
	Emit,
	ModuleDependencies,
	Params,
} from "../../../shared/contracts/backend_module";
import type {
	LedStateName,
	LedTrigger,
} from "../../../shared/contracts/module_capabilities";
import { ApiError, oneOf } from "../../../shared/params";
import type { ModuleCore } from "../../backend/module_core";
import { LedController, VALID_TRIGGERS } from "./led_controller";
import log from "./log";

/**
 * The named LED states — the stable API other modules and the dashboard act
 * on. Trigger meanings: `default-on` = solid, `heartbeat` = blinking,
 * `none` = off.
 */
export const LED_STATES = {
	systemStarted: { blue: "default-on", green: "none" },
	encoderRunning: { blue: "heartbeat", green: "default-on" },
	relayRunning: { blue: "default-on", green: "heartbeat" },
	idle: { blue: "none", green: "none" },
} as const satisfies Record<string, { blue: LedTrigger; green: LedTrigger }>;

export type LedState = keyof typeof LED_STATES;

let core: ModuleCore | undefined;
let emit: Emit | undefined;
/** The last successfully applied named state (undefined = none applied yet). */
let activeState: LedState | undefined;

/** The module's persisted slice (basePath is the only optional field). */
function slice(): { basePath?: string } | undefined {
	return (core?.state.settings.modules?.led ?? undefined) as
		| { basePath?: string }
		| undefined;
}

/** The sysfs root: the persisted `basePath` when set, else the real one. */
function basePath(): string {
	const base = slice()?.basePath;
	return typeof base === "string" && base ? base : "/sys/class/leds";
}

/** Fresh per call — construction is allocation-only, so a moved slice can
 * never leave a stale path behind. */
const leds = (): LedController => new LedController({ basePath: basePath() });

/** The live triggers; `{ unknown, unknown }` when sysfs cannot be read. */
function triggers(): { blue: string; green: string } {
	try {
		return { blue: leds().blue, green: leds().green };
	} catch {
		return { blue: "unknown", green: "unknown" };
	}
}

/** Whether the board LED sysfs is present at all. */
function sysfsPresent(): boolean {
	try {
		void leds().blue;
		return true;
	} catch {
		return false;
	}
}

/** Apply one trigger and publish the new state (throw on failure). */
function setTrigger(color: "blue" | "green", trigger: LedTrigger): void {
	if (color === "blue") leds().blue = trigger;
	else leds().green = trigger;
	const t = triggers();
	emit?.("led.state", { state: activeState, ...t }, { retain: true });
}

/** Apply a named state (throw on failure). */
function applyState(state: LedState): void {
	const { blue, green } = LED_STATES[state];
	setTrigger("blue", blue);
	setTrigger("green", green);
	activeState = state;
}

const ledControl = {
	setBlueTrigger: (trigger: LedTrigger) => setTrigger("blue", trigger),
	setGreenTrigger: (trigger: LedTrigger) => setTrigger("green", trigger),
	setState: (state: LedStateName) =>
		applyState(oneOf(state, "state", Object.keys(LED_STATES)) as LedState),
	getStatus: () => triggers(),
};

const registration: BackendModule<ModuleCore> = {
	kind: "device",
	id: "led",
	title: "LEDs",
	titleKey: "led.title",
	configDefaults: {},
	requireEnabled: true,
	methods: [
		"led.setBlueTrigger",
		"led.setGreenTrigger",
		"led.setState",
		"led.getStatus",
	],
	events: ["led.state"],
	log,
	services: { capabilities: { "led.control": ledControl } },
	dashboardActions: [
		{
			id: "state.systemStarted",
			label: "act.led.system_started",
			icon: "🔵",
			method: "led.setState",
			params: { state: "systemStarted" },
		},
		{
			id: "state.encoderRunning",
			label: "act.led.encoder_running",
			icon: "📹",
			method: "led.setState",
			params: { state: "encoderRunning" },
		},
		{
			id: "state.relayRunning",
			label: "act.led.relay_running",
			icon: "🔁",
			method: "led.setState",
			params: { state: "relayRunning" },
		},
		{
			id: "state.idle",
			label: "act.led.idle",
			icon: "⚫",
			method: "led.setState",
			params: { state: "idle" },
		},
	],
	bind(c) {
		core = c;
	},
	async start(ctx) {
		core = ctx.core;
		emit = ctx.emit;
		// Best-effort: a box without board LEDs (dev machine, CI, a PC role)
		// must keep running — the state application is simply skipped.
		try {
			applyState("systemStarted");
			ctx.log("led", "LEDs set to systemStarted");
		} catch (e) {
			activeState = undefined;
			ctx.log(
				"led",
				`board LEDs unavailable, state not applied: ${(e as Error).message}`,
			);
		}
	},
	async stop() {
		// Both off on the way out; a missing sysfs is not an error.
		try {
			setTrigger("blue", "none");
			setTrigger("green", "none");
		} catch {
			// nothing to turn off
		}
		emit = undefined;
	},
	async status() {
		return {
			led: { state: activeState, ...triggers(), available: sysfsPresent() },
		};
	},
	/** Modules panel preflight: board LEDs present? */
	async checkDependencies(): Promise<ModuleDependencies> {
		return sysfsPresent()
			? { ok: true }
			: { ok: false, messageKey: "led.deps_none" };
	},
	async dispatch(method, params: Params) {
		try {
			switch (method) {
				case "led.setBlueTrigger": {
					const trigger = oneOf(params.trigger, "trigger", VALID_TRIGGERS);
					setTrigger("blue", trigger);
					return triggers();
				}
				case "led.setGreenTrigger": {
					const trigger = oneOf(params.trigger, "trigger", VALID_TRIGGERS);
					setTrigger("green", trigger);
					return triggers();
				}
				case "led.setState": {
					const state = oneOf(
						params.state,
						"state",
						Object.keys(LED_STATES),
					) as LedState;
					applyState(state);
					return { state, ...triggers() };
				}
				case "led.getStatus":
					return triggers();
				default:
					throw new ApiError(`unknown method ${method}`);
			}
		} catch (e) {
			// sysfs failures (missing files, permissions) keep their path in
			// the message.
			throw e instanceof ApiError ? e : new ApiError((e as Error).message, 500);
		}
	},
};

export default registration;
