/* Cross-module capability contracts.
 *
 * Every name here is a capability registered on the module capability bus
 * (see `shared/capabilities.ts`). Modules never import each other — the
 * consumer resolves the named capability at bind time and codes against
 * this contract, so producers and consumers stay decoupled. */

/** A ModemManager modem with the details the device panels display. */
export interface Modem {
	index: number;
	path: string;
	state: string;
	powerState: string;
	signalQuality?: number;
	accessTech?: string;
	operatorName?: string;
	registrationState?: string;
	model?: string;
	manufacturer?: string;
	imei?: string;
	primaryPort?: string;
	deviceId?: string;
	simPath?: string;
	/** Current band mode from `modem.generic.current-modes`. `allowed` is empty
	 * when the modem is in auto mode (no fixed band). Set for `mm` modems. */
	currentModes?: { allowed: string[]; preferred: string[] };
	/** The RATs the modem supports, from `modem.generic.supported-modes`. */
	supportedModes?: string[];
	/** The exact (allowed, preferred) RAT combinations the modem accepts,
	 * each as a bitmask over generation order (bit 0 = 2G/GSM, 1 = 3G/UMTS,
	 * 2 = 4G/LTE, 3 = 5G/NR) — mmcli only sets combinations from this list.
	 * Empty/absent = MM reported none (requests are sent as-is). */
	supportedCombinations?: { allowed: number; preferred: number }[];
	/** Carrier IPv4 gateway (from the active bearer). Cellular gateways never
	 * appear in the main routing table, so the network module needs this to
	 * build a working per-uplink default route. */
	gateway?: string;
	/** Carrier IPv6 gateway (from the active bearer), when the bearer is
	 * dual-stack. */
	gateway6?: string;
}

/** A PLMN seen by a 3GPP network scan (`modems.scan`). */
export interface ScannedNetwork {
	/** The PLMN as reported by the scan, dotted "MCC,MNC" (e.g. "505,01"). */
	plmn: string;
	/** MCC + MNC as contiguous digits (e.g. "50501") — the form ModemManager's
	 * RegisterToOperator (`mmcli --3gpp-register-in-operator`) expects. */
	plmnId: string;
	/** The modem's registration state for this PLMN: current / available / forbidden. */
	status: string;
	/** The radio access technology the scan saw for this PLMN (gsm / umts / lte / nr5g). */
	accessTech?: string;
	operatorName?: string;
}

/** The `modems.source` capability (modems module): enumerate modems and
 * resolve the network interface each one currently sits on (its bonding
 * alias), so the network module can enrich its interface list. */
export interface ModemSource {
	detect(): Promise<Modem[]>;
	modemIface(modem: Modem): Promise<string | null>;
}

/** IPv4 interface usable for bonding (enriched with modem details when bonded to one). */
export interface Iface {
	iface: string;
	ip: string;
	prefix: number;
	cidr: string;
	speed?: number;
	modemIndex?: number;
	modemPath?: string;
	signalQuality?: number;
	operatorName?: string;
	accessTech?: string;
	registered?: boolean;
	connectionState?: string;
	/** Carrier IPv4 gateway (modems only). Cellular gateways are not in the
	 * main routing table, so the reconfigure plan uses this to build a
	 * working per-uplink default route. */
	gateway?: string;
}

/** The `network.interfaces` capability (network module): enumerate the
 * machine's IPv4 interfaces, the bond selection they form, and observe
 * changes, so per-interface consumers (ctrlink-relay) keep their
 * per-interface state in sync with the OS and the srtla module can apply
 * the source routing + uplinks file the bond implies. */
export interface NetworkInterfaces {
	/** Every non-loopback interface with at least one IPv4 address. */
	list(): Array<{ name: string; addresses: string[] }>;
	/** Detect the IPv4 interfaces (modem-enriched); pass `modemList` when the
	 * caller already listed the modems (the IP-only paths do not need the
	 * ModemManager lookups). */
	detect(modemList?: Modem[]): Promise<Iface[]>;
	/** The interfaces in the current bond selection, in selection order. */
	selected(all: Iface[]): Iface[];
	/** Convert a legacy *include* selection to the exclusion form (no-op when
	 * already migrated or fresh). */
	migrateSelection(all: Iface[]): Promise<void>;
	/** Register an interface-set change handler; returns the unsubscribe. */
	onChanged(handler: () => void): () => void;
	/** Register a debounced-reconcile handler: it runs on every relevant
	 * netlink event (and a manual reconfigure), before the interface-change
	 * handlers fire; returns the unsubscribe. */
	onReconcile(handler: () => Promise<unknown>): () => void;
	/** Register a "this netlink route event is self-generated" classifier
	 * (the srtla module classifies its own source-routing tables); returns
	 * the unsubscribe. */
	onSelfGeneratedEvent(check: (line: string) => Promise<boolean>): () => void;
	/**
	 * Start the live interface monitor if it is not already running (e.g. when
	 * the network module's slice is disabled on this role); no-op otherwise.
	 */
	ensureMonitoring(): Promise<void>;
}

/** A tunnel interface a CtrLink relay offers (see shared/ctrlink_discovery). */
export interface CtrlinkSharedEndpoint {
	/** The relay-side TUN name. */
	name: string;
	/** The relay LAN address the UDP relay binds to. */
	address: string;
	/** The UDP relay port for this interface. */
	listenPort: number;
	state?: "up" | "down";
}

/** A relay the encoder has learned about (via UDP announce). */
export interface CtrlinkDiscoveredRelay {
	/** The relay's primary LAN address (stable identity; the registry key). */
	host: string;
	hostname?: string;
	interfaces: CtrlinkSharedEndpoint[];
	/** Epoch ms we last heard from this relay (shown as "last discovered"). */
	lastSeen?: number;
	/**
	 * `true` while the relay's control-channel WebSocket is open (protocol.md
	 * §3: the relay dials the encoder's WS server). The network card renders a
	 * green dot next to the relay name when this is set — a live WS is a
	 * stronger "reachable" signal than a TTL'd UDP announce.
	 */
	wsConnected?: boolean;
}

/** The `network.ctrlink` capability (network module): the small registry of
 * relays the encoder has learned about, surfaced on the network card's
 * interface list grouped per-relay. The encoder's `ctrlink_streamer` module
 * writes to it as relays discover themselves (UDP announce); the network card
 * reads it to render the grouped "shared interfaces" sections. */
export interface CtrlinkRegistry {
	/** Upsert a relay entry (by host). */
	upsertRelay(relay: CtrlinkDiscoveredRelay): void;
	/** Drop a relay that is no longer heard. */
	dropRelay(host: string): void;
	/** The currently-registered relays. */
	listRelays(): CtrlinkDiscoveredRelay[];
}

/** A programmatically registered uplink (e.g. a Ctrlink TUN interface IP). */
export interface UplinkEntry {
	/** Stable unique id (e.g. `ctrlink:ctrlink0`). */
	id: string;
	/** The source IP to add to the uplinks file. */
	source: string;
	/** Human label for status panels (optional). */
	label?: string;
}

/** A trigger name accepted by the Pi board LED sysfs `trigger` files. */
export type LedTrigger = "none" | "default-on" | "heartbeat";

/** One of the named LED states of the led module (`LedState`). */
export type LedStateName =
	| "systemStarted"
	| "encoderRunning"
	| "relayRunning"
	| "idle";

/** The `led.control` capability (led module): drive the board LEDs by
 * named state (encoder/relay mark their phase on start/stop) or set the
 * individual triggers directly. Synchronous on purpose — call sites should
 * stay simple. Throws a 400-class error on unknown triggers/states; the
 * sysfs failures surface as plain Errors naming the path. */
export interface LedControl {
	setBlueTrigger(trigger: LedTrigger): void;
	setGreenTrigger(trigger: LedTrigger): void;
	setState(state: LedStateName): void;
	getStatus(): { blue: string; green: string };
}

/** The `network.uplinks` capability (srtla module): the bond source-IP
 * file the bonding consumer (encoder) bonds its SRTLA sink over, plus
 * change notification so it can reload when the bond changes.
 *
 * `add`/`remove`/`list` expose programmatic uplinks: an entry is merged into
 * the uplinks file alongside the detected bond IPs (deduplicated, extras
 * last) and `onChanged` handlers fire when the file changes. Two gates keep
 * an entry from stalling the consumer (its SRTLA sender binds every source
 * IP *locally*): the bond selection wins (an entry whose `source` sits on
 * an interface excluded from the bond stays out of the file), and so does
 * liveness — an entry whose `source` sits on no interface at all (an
 * interface that has vanished, e.g. an unplugged modem's TUN) is withheld
 * until the address appears again, no re-registration needed. `source` must
 * be a valid IPv4 literal — `add` rejects anything else. */
export interface Uplinks {
	/** The uplinks file path the consumers bond their SRTLA sender over. */
	file(): string;
	/** Bring the uplinks file in line with the bond selection (creating it when missing). */
	ensure(): Promise<void>;
	/** Register an uplinks-changed handler; returns the unsubscribe. */
	onChanged(handler: () => Promise<void>): () => void;
	/** Add (or replace, by id) a programmatic uplink; rejects bad sources. */
	add(entry: UplinkEntry): Promise<void>;
	/** Remove a programmatic uplink by id; no-op when the id is unknown. */
	remove(id: string): Promise<void>;
	/** The currently registered programmatic uplinks. */
	list(): UplinkEntry[];
}

/** A UVC (USB Video Class) camera the uvc module can drive. */
interface UvcDevice {
	/** The USB device address — the stable identifier of this device. */
	deviceAddress: number;
	/** The vendor id (`vid:pid` as reported by the device). */
	vid: number;
	/** The product id. */
	pid: number;
	/** The product string descriptor ("USB Camera" when the device omits it). */
	name: string;
	/** The UVC standard control names the device advertises. */
	controls: string[];
}

/** One field of a UVC control (the wire form of the spec's field entries). */
interface UvcControlField {
	/** The field name (e.g. `wBrightness`, `bPan`, `bTilt`). */
	name: string;
	/** The spec field type — NUMBER, BITMAP or BOOLEAN. */
	type: "NUMBER" | "BITMAP" | "BOOLEAN";
	/** Meaningful values of a BITMAP/BOOLEAN field (e.g. `{ MANUAL: 1 }`), when the catalogue names them. */
	options?: Record<string, number>;
}

/** The static definition of a UVC standard control (no device access). */
export interface UvcControlInfo {
	/** The control name (e.g. `brightness`, `absolute_zoom`). */
	name: string;
	/** The fields the control carries, in field order (the `set` value order). */
	fields: UvcControlField[];
}

/**
 * The `uvc.devices` capability (uvc module): read and write the UVC standard
 * controls (brightness, contrast, gain, focus, zoom, …) of the connected USB
 * webcams. Throws a 400-class `ApiError` on unknown devices/controls and a
 * 500-class one when the control transfer fails (device busy, not supported).
 */
export interface UvcDevices {
	/** The UVC cameras on the bus (empty on a box without cameras). */
	list(): Promise<UvcDevice[]>;
	/** The static definition of `control` (its fields in `set` order). */
	describe(control: string): UvcControlInfo;
	/** The current value of `control` (its field map, e.g. `{ wBrightness: 8 }`). */
	get(deviceAddress: number, control: string): Promise<Record<string, number>>;
	/**
	 * The min/max range of `control` — a single number pair for single-field
	 * controls, per-field arrays for multi-field ones (e.g. absolute_pan_tilt).
	 * Throws (400) when the device does not answer range requests.
	 */
	range(
		deviceAddress: number,
		control: string,
	): Promise<{ min: number; max: number } | { min: number[]; max: number[] }>;
	/**
	 * Set `control` to `values` (one entry per control field, in field order).
	 * Throws (400) when the number of values does not match the fields.
	 */
	set(
		deviceAddress: number,
		control: string,
		values: number[],
	): Promise<number[]>;
}
