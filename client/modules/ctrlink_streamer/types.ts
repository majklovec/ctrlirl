/** CtrLink encoder-side (streamer) module types. Spec doc: TODO/100-ctrlink.md
 * §6, extended for the multi-relay / one-TUN-per-interface design (§6.3
 * extension).
 */

import type {
	CtrlinkStreamerRuntimeStatus,
	CtrlinkStreamerTunnelStatus,
} from "../../../shared/contracts/ctrlink_streamer";
import type { CtrlinkDiscoveredRelay } from "../../../shared/ctrlink_discovery";

export type {
	CtrlinkStreamerRuntimeStatus,
	CtrlinkStreamerTunnelStatus,
} from "../../../shared/contracts/ctrlink_streamer";

/** The module's persisted config (`state.data.ctrlinkStreamer`). The module
 * runs permanently on encoders (no `enabled` toggle). */
export interface CtrlinkStreamerConfig {
	/**
	 * Each TUN `relay{X}link{Y}` gets the local IP `10.{90+X}.{Y}.1` — derived
	 * from the relay ordinal X and the interface ordinal Y within that relay,
	 * so it is never a hand-typed base address.
	 */
	prefixLength: number;
	mtu: number;
	keepaliveIntervalMs: number;
	/** Register each TUN IP as a network uplink so the SRTLA sender picks it up. */
	autoRegisterUplink: boolean;
	/**
	 * Build plain-UDP↔TUN virtual uplinks from the relay's `tunnel` offers —
	 * default **true**. When true each offered uplink becomes a
	 * `rltun<R>_<if>`
	 * vif (`R` = the relay's stable index on this encoder, so two relays with
	 * the same uplink name can't clash) with a per-vif routing table
	 * (SRTLA-ready). Toggled by the
	 * `tunnel` key; `wireGuard` is kept as a compat alias (read as
	 * `tunnel ?? wireGuard`).
	 */
	tunnel?: boolean;
	/** Compat alias for `tunnel` (the transport used to be kernel WireGuard).
	 * Read as `tunnel ?? wireGuard`; new configs should use `tunnel`. */
	wireGuard?: boolean;
	runtimeStatusFile: string;
	logLevel: CtrlinkLogLevel;
	/**
	 * The encoder's WebSocket SERVER port (protocol.md §3: the encoder is the
	 * WS server, the relay dials in). Advertised to relays in the encoder
	 * announce as `ws_port`.
	 */
	wsPort: number;
	/**
	 * Optional auth token the relay must echo in the WS handshake
	 * (`?token=...`). Empty = open (LAN-internal; the relay learns it from
	 * the encoder announce).
	 */
	announceToken: string;
	/**
	 * How long to keep a relay's tunnel offer (and its `rltun<R>_<if>` vif)
	 * after the relay stops advertising it — a brief flap (the relay's iface
	 * losing its IPv4 / the leg going down) must not tear the vif down only
	 * to rebuild it seconds later. After this window with no re-announce the
	 * vif is torn down. `0` = immediate teardown (no grace). Default 30 000.
	 */
	tunnelOfferGraceMs: number;
}

export type CtrlinkLogLevel = "trace" | "debug" | "info" | "warn" | "error";

/** One relay entry in the runtime status file (§9.1). */
export type CtrlinkStreamerRelayStatus = CtrlinkStreamerTunnelStatus;

/** The runtime status file's shape (output only, never a config store). */
export interface CtrlinkStreamerStatusFile {
	connected: boolean;
	relays: CtrlinkStreamerRelayStatus[];
}

/** The device `status` view contribution for `modules["ctrlink_streamer"]`. */
export interface CtrlinkStreamerView {
	running: boolean;
	state: CtrlinkStreamerRuntimeStatus["state"];
	config: CtrlinkStreamerConfig;
	runtime: CtrlinkStreamerRuntimeStatus;
	/** Relays learned via UDP announce (their shared interfaces). */
	discoveredRelays: CtrlinkDiscoveredRelay[];
}
