/*
 * Pure parsers for `ip route get <dest>` output, shared by the data-plane
 * modules that classify routes (direct-connected interfaces, tunnel
 * transports, default-route failover anchors). They only read the string —
 * the commands themselves stay with the modules that run them.
 *
 * Kernel output looks like:
 *   10.0.0.0/24 dev br0 proto kernel scope link src 10.0.0.5
 *   default via 192.168.1.1 dev wlan0 proto static src 192.168.1.23
 */

/** The egress device name, or undefined when the output has no `dev`. */
export function routeDev(out: string): string | undefined {
	return out.match(/\bdev\s+([A-Za-z0-9_.-]+)/)?.[1];
}

/** The source IPv4 the kernel would use for the destination. */
export function routeSrc(out: string): string | undefined {
	return out.match(/\bsrc\s+(\d+\.\d+\.\d+\.\d+)/)?.[1];
}

/** True when the route has no `via` gateway — the kernel reaches the
 * destination directly, i.e. it is on-link. */
export function routeOnLink(out: string): boolean {
	return !/\bvia\s/.test(out);
}
