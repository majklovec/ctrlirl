import { errorMessage } from "../../../shared/util";
import { log } from "./log_client";
import type { ModemInfo } from "./types";

const WATCH_MS = 1_000;
/** The periodic (cheap-to-skip) health pass runs every N watch ticks (5 s). */
const HEALTH_EVERY = 5;

interface AutodialDependencies {
	detectModems: () => Promise<ModemInfo[]>;
	ensureGsmConn: (modem: ModemInfo) => Promise<string | null>;
	gsmConnActive: (uuid: string) => Promise<boolean>;
	activateGsmConn: (uuid: string) => Promise<boolean>;
	/** Hard-reset a `failed`/`failing` modem (`mmcli --reset`). */
	resetModem: (index: number) => Promise<boolean>;
	/** Watch cadence in ms (tests shorten it). */
	watchMs?: number;
}

/**
 * Owns the drop-detection + auto-reconnect loop, independent of modem
 * operations. A modem that leaves a dial-ready state is reconnected on the
 * SAME tick the drop is seen (≈1 s), not on the next slow pass: a failed
 * modem is reset, and the dial (`conn up` with a long timeout) blocks
 * until the modem re-registers, so the bearer is attached the moment
 * registration comes back. A deliberately `disabled` modem is left alone.
 */
export function createModemAutodial(deps: AutodialDependencies) {
	const watchMs = deps.watchMs ?? WATCH_MS;
	let timer: ReturnType<typeof setInterval> | null = null;
	let busy = false;
	let tickCount = 0;
	/** Last seen state per modem index — the drop detector. */
	const lastState = new Map<number, string>();

	/** States that can take a dial right now (and mean "the uplink is up"). */
	function dialReady(state: string): boolean {
		return (
			state.startsWith("registered") ||
			state.startsWith("activating") ||
			state === "connecting" ||
			state === "connected" ||
			state === "active"
		);
	}

	/** Ensure the gsm profile exists and is active; true when it is after. */
	async function dial(modem: ModemInfo): Promise<boolean> {
		const uuid = await deps.ensureGsmConn(modem);
		if (!uuid) return false;
		if (await deps.gsmConnActive(uuid)) return true;
		log.info(`bringing up gsm connection ${uuid} for modem ${modem.index}`);
		return deps.activateGsmConn(uuid);
	}

	/**
	 * Immediate path when a modem drops out of a dial-ready state. The dial's
	 * `conn up` waits for the modem to come back, so this resolves on
	 * re-attach; a failed attempt lets the NEXT tick re-see the drop so it
	 * retries soon after (≈watchMs).
	 */
	async function reconnect(modem: ModemInfo): Promise<boolean> {
		if (modem.state === "failed" || modem.state === "failing") {
			log.info(`modem ${modem.index} failed — resetting`);
			await deps.resetModem(modem.index);
		}
		return dial(modem);
	}

	async function tick(): Promise<void> {
		if (busy) return;
		busy = true;
		try {
			for (const modem of await deps.detectModems()) {
				const prev = lastState.get(modem.index);
				const dropped =
					prev !== undefined && dialReady(prev) && !dialReady(modem.state);
				if (dropped) {
					if (modem.state === "disabled") {
						// The operator disabled this modem — leave it alone;
						// the dial-ready transition back up re-engages it.
						lastState.set(modem.index, modem.state);
						log.info(
							`modem ${modem.index} disabled (${prev} → disabled) — not dialing`,
						);
						continue;
					}
					log.info(
						`modem ${modem.index} dropped (${prev} → ${modem.state}) — reconnecting`,
					);
					lastState.set(modem.index, modem.state);
					// Fire-and-forget: a `conn up` can block up to
					// ACTIVATE_TIMEOUT_S waiting for re-registration; it
					// must not stall the drop watch. A failed reconnect
					// re-exposes the drop (only if the state hasn't moved
					// since) so the next tick retries.
					void reconnect(modem)
						.then((ok) => {
							if (!ok && lastState.get(modem.index) === modem.state)
								lastState.set(modem.index, prev);
						})
						.catch((err: unknown) => {
							log.warn(
								`reconnect for modem ${modem.index} failed: ${errorMessage(err)}`,
							);
							if (lastState.get(modem.index) === modem.state)
								lastState.set(modem.index, prev);
						});
					continue;
				}
				lastState.set(modem.index, modem.state);
				if (dialReady(modem.state) && tickCount % HEALTH_EVERY === 0)
					void dial(modem).catch((err: unknown) =>
						log.warn(
							`autodial for modem ${modem.index} failed: ${errorMessage(err)}`,
						),
					);
			}
		} finally {
			busy = false;
			tickCount++;
		}
	}

	function runTick(): void {
		void tick().catch((err: unknown) =>
			log.warn(`autodial error: ${errorMessage(err)}`),
		);
	}

	return {
		start(): void {
			if (timer) return;
			log.info(
				`auto-dial loop started (watch ${watchMs}ms, health every ${watchMs * HEALTH_EVERY}ms)`,
			);
			runTick();
			timer = setInterval(runTick, watchMs);
		},
		stop(): void {
			if (!timer) return;
			clearInterval(timer);
			timer = null;
		},
	};
}
