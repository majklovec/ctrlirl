/**
 * dhcp_server wire shapes: the module's settings slice, the lease record
 * parsed from dnsmasq's lease file, and the status fragment the device card
 * renders (also the `dhcp.status` event payload and the `dhcp.status` RPC
 * result).
 */

/** The module's persisted settings slice (`settings.modules.dhcp_server`). */
export interface DhcpServerConfig {
	enabled: boolean;
	/** LAN interface name (e.g. "eth1", "br0"). */
	interface: string;
	/** Static IPv4 address assigned to the LAN interface via netplan. */
	staticAddress: string;
	/** Network prefix length (e.g. 24). */
	prefixLength: number;
	/** First DHCP-assignable IPv4 address (inclusive). */
	rangeStart: string;
	/** Last DHCP-assignable IPv4 address (inclusive). */
	rangeEnd: string;
	/** Lease duration string accepted by dnsmasq (e.g. "12h", "7d"). */
	leaseTime: string;
	/** Optional explicit gateway pushed to clients; empty = dnsmasq uses the interface IP. */
	gateway?: string;
	/** Optional DNS server(s) pushed to clients (comma-separated); empty = none. */
	dns?: string;
	/** Optional domain pushed to clients. */
	domain?: string;
	/** Netplan file name written under /etc/netplan (default "90-ctrlirl-dhcp.yaml"). */
	netplanFile?: string;
	/** WAN interface for masquerade; empty = NAT disabled. */
	wanInterface?: string;
	/** Explicit NAT toggle; default true. NAT is on only when wanInterface is non-empty. */
	enableNat?: boolean;
}

/** One parsed dnsmasq lease (file format: `expiry mac ip hostname client-id`). */
export interface DhcpLease {
	/** Unix timestamp of expiry, 0 = infinite/static. */
	expiresAt: number;
	mac: string;
	ip: string;
	hostname: string;
	clientId: string;
}

/** The `dhcp` status fragment / event payload. */
export interface DhcpServerStatus {
	/** Whether ctrlirl-dhcp.service is active right now. */
	active: boolean;
	/** Number of parsed leases. */
	leaseCount: number;
	/** The parsed leases, sorted by IP (numeric-aware). */
	leases: DhcpLease[];
	/** Whether the isolated `ctrlirl_nat` nft table (NAT) is in place. */
	natActive: boolean;
	/** Last provisioning error (cleared on a clean run; the card shows it). */
	lastError?: string;
}
