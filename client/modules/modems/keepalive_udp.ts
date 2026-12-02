import { dlopen, FFIType, ptr, read } from "bun:ffi";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

// A DNS query for the root's A record; 1.1.1.1:53 is a DNS service.
const PACKET = Buffer.from([0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 1]);

/** Expand a textual IPv6 address (incl. `::` compression) to 16 raw bytes. */
function ipv6Bytes(addr: string): Buffer {
	const [head, tail] = (
		addr.includes("::") ? addr.split("::") : [addr, ""]
	).map((part) =>
		part
			.split(":")
			.filter((group) => group.length > 0)
			.map((group) => Number.parseInt(group, 16)),
	);
	const groups = [
		...head,
		...new Array(Math.max(0, 8 - head.length - tail.length)).fill(0),
		...tail,
	];
	const out = Buffer.alloc(16);
	for (let i = 0; i < groups.length; i++)
		out.writeUInt16BE((groups[i] ?? 0) & 0xffff, 2 * i);
	return out;
}

let libc: ReturnType<typeof loadLibc> | undefined;

function loadLibc() {
	if (process.platform !== "linux")
		throw new Error("Modem UDP keepalives require Linux");
	return dlopen("libc.so.6", {
		socket: {
			args: [FFIType.i32, FFIType.i32, FFIType.i32],
			returns: FFIType.i32,
		},
		setsockopt: {
			args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.u32],
			returns: FFIType.i32,
		},
		sendto: {
			args: [
				FFIType.i32,
				FFIType.ptr,
				FFIType.u64_fast,
				FFIType.i32,
				FFIType.ptr,
				FFIType.u32,
			],
			returns: FFIType.i64_fast,
		},
		close: { args: [FFIType.i32], returns: FFIType.i32 },
		__errno_location: { args: [], returns: FFIType.ptr },
		strerror: { args: [FFIType.i32], returns: FFIType.cstring },
	});
}

/** Send one UDP datagram (IPv4 or IPv6) via a particular Linux interface,
 * without waiting for a reply. */
export async function sendKeepalive(
	iface: string,
	target: string,
	port: number,
): Promise<void> {
	if (!/^[a-zA-Z0-9_.-]{1,15}$/.test(iface))
		throw new Error(`Invalid network interface ${JSON.stringify(iface)}`);
	if (!Number.isInteger(port) || port < 1 || port > 65535)
		throw new Error(`Invalid UDP keepalive port ${port}`);
	const family = isIP(target);
	// A literal address is used as-is; a host name resolves to IPv4 (the
	// classic probe target is `1.1.1.1`, and IPv6 literals are not host
	// names).
	const address =
		family === 4 || family === 6
			? (target as string)
			: await lookup(target, { family: 4 }).then((r) => r.address);
	const name = Buffer.from(`${iface}\0`);
	// `isIP` returns 4/6; the kernel and sockaddr structs use AF_INET (2)
	// and AF_INET6 (10).
	const af = family === 6 ? 10 : 2;
	// struct sockaddr (16 B, IPv4) or sockaddr_storage (40 B, IPv6) — the
	// `sendto` address is at the front of either layout. `sa_family` is
	// native little-endian; the port field is network-byte-order.
	const dest = Buffer.alloc(family === 6 ? 40 : 16);
	dest.writeUInt16LE(af, 0);
	dest.writeUInt16BE(port, 2);
	if (family === 6) ipv6Bytes(address).copy(dest, 8);
	else {
		const host = (address as string).split(".").map(Number);
		for (let i = 0; i < 4; i++) dest[4 + i] = host[i];
	}

	libc ??= loadLibc();
	const api = libc.symbols;
	const failure = (operation: string): Error => {
		const errnoPtr = api.__errno_location();
		const errno = errnoPtr === null ? 0 : read.i32(errnoPtr);
		return new Error(
			`${operation}: ${api.strerror(errno) ?? `errno ${errno}`}`,
		);
	};
	// SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC; the socket family must
	// match the destination family.
	const fd = api.socket(af, 2 | 0x800 | 0x80000, 0);
	if (fd < 0) throw failure("socket");
	try {
		// SO_BINDTODEVICE prevents policy/default routes from choosing a different uplink.
		if (api.setsockopt(fd, 1, 25, ptr(name), name.length) !== 0)
			throw failure(`SO_BINDTODEVICE ${iface}`);
		// addrlen is the REAL address-struct size (16 = sockaddr_in,
		// 28 = sockaddr_in6), not the oversized storage buffer.
		const sent = api.sendto(
			fd,
			ptr(PACKET),
			PACKET.length,
			0,
			ptr(dest),
			family === 6 ? 28 : 16,
		);
		if (sent < 0) throw failure(`UDP send via ${iface}`);
		if (Number(sent) !== PACKET.length)
			throw new Error(`Incomplete UDP send via ${iface}: ${sent} bytes`);
	} finally {
		api.close(fd);
	}
}
