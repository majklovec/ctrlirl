/** Runtime status shared by the CtrLink streamer and network modules. */
export interface CtrlinkStreamerTunnelStatus {
	interfaceName: string;
	interfaceAddress: string;
	relayHost: string;
	relayPort: number;
	uplinkRegistered: boolean;
	stats: { txPackets: number; rxPackets: number };
	lastError?: string;
}

/** Live status pushed by `ctrlink_streamer` and consumed by device panels. */
export interface CtrlinkStreamerRuntimeStatus {
	state: "idle" | "starting" | "running" | "error";
	running: boolean;
	tunnels: CtrlinkStreamerTunnelStatus[];
	txPackets: number;
	rxPackets: number;
	txBytes: number;
	rxBytes: number;
	lastError?: string;
	lastMdnsAnnounceAt?: number;
	lastUdpAnnounceAt?: number;
}
