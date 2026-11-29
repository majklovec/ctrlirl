function toUint32(octets: readonly number[]): number {
    return octets.reduce((value, octet) => (value << 8) + octet, 0) >>> 0;
}

function toAddress(value: number): string {
    return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

function networkNumber(octets: readonly number[], prefix: number): number {
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (toUint32(octets) & mask) >>> 0;
}

const octetsOf = (address: string): number[] =>
    address.split(".").map((octet) => Number.parseInt(octet, 10));

export function networkCidr(address: string, prefix: number): string {
    return `${toAddress(networkNumber(octetsOf(address), prefix))}/${prefix}`;
}

/** When no gateway is published, try the subnet's first host. A /31 or /32
 * gets an on-link route instead; never use the interface's own address. */
export function leaselessGateway(address: string, prefix: number): string | null {
    if (prefix > 30) return null;
    const octets = octetsOf(address);
    if (octets.length !== 4 || octets.some(Number.isNaN)) return null;
    const first = toAddress(networkNumber(octets, prefix) + 1);
    return first !== address ? first : null;
}
