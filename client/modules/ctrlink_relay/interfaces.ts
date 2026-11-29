interface InterfaceFilterConfig {
    interfaceAllow: string[];
    interfaceIgnore: string[];
}

interface InterfaceAddressConfig extends InterfaceFilterConfig {
    interfaceNameOverrides: Record<string, string>;
}

export function nameEligible(
    name: string,
    allow: RegExp[],
    ignore: RegExp[],
): boolean {
    // Avoid duplicate bridge uplinks and recursive rtltun_<if> tunnels.
    if (/^br-/.test(name) || /^rtltun_/.test(name)) return false;
    return allow.length > 0
        ? allow.some((re) => re.test(name))
        : !ignore.some((re) => re.test(name));
}

/** Return the sorted interfaces with addresses that match the relay filters. */
export function eligibleInterfaces(
    ifaces: Array<{ name: string; addresses: string[] }>,
    cfg: InterfaceFilterConfig,
): string[] {
    const allow = cfg.interfaceAllow.map((rule) => new RegExp(rule, "i"));
    const ignore = cfg.interfaceIgnore.map((rule) => new RegExp(rule, "i"));
    return ifaces
        .filter((iface) => iface.addresses.length > 0)
        .filter((iface) => nameEligible(iface.name, allow, ignore))
        .map((iface) => iface.name)
        .sort();
}

export function advertisedInterfaces(
    ifaces: Array<{ name: string; addresses: string[] }>,
    cfg: InterfaceFilterConfig,
    directIfaces: ReadonlySet<string>,
): string[] {
    return eligibleInterfaces(ifaces, cfg).filter(
        (name) => !directIfaces.has(name),
    );
}

export function ifaceAddress(
    name: string,
    ifaces: Array<{ name: string; addresses: string[] }>,
    cfg: InterfaceAddressConfig,
): string | undefined {
    const override = cfg.interfaceNameOverrides[name];
    if (override) return override;
    return ifaces.find((iface) => iface.name === name)?.addresses[0];
}
