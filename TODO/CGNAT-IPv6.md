Here is a comprehensive, implementation-ready handoff document tailored for an AI coding agent working in majklovec/ctrlirl.

Engineering Handoff: Mitigating 30-Minute Mobile CGNAT Disconnects in Ctrl-IRL

1. Problem Statement & Root Cause Analysis

• Symptom: Live streams disconnect/drop every ~30 minutes when using mobile uplinks on Vodafone CZ (and similar CGNAT carriers).
• System Topology:
• Encoder box (encoder role): Runs ctrlirl-coder (SRTLA sender), which binds strictly to IPv4 source addresses listed in UPLINKS*FILE (srtla_ips.txt) — both direct local interfaces and virtual tunnel interfaces (rltun<R>*<if> at 10.<ns>.<slot+1>.2) provided by ctrlink*streamer.
• Relay box (ctrlink_relay role): Hosts the cellular modems (wwan0, usb0, etc.) managed via ModemManager + NetworkManager. Exposes each uplink as a TUN leg (rtltun*<if> at 10.<ns>.<slot+1>.1) via @ctrlirl/udp-relay (createUdpRelay), which policy-routes and NATs (MASQUERADE) IPv4 packets out of each modem's cellular interface toward the SRTLA ingest server (srtla*rec).
• Root Causes Found in Codebase: 1. IPv6 Explicitly Disabled on Modems: In client/modules/modems/modems.ts (ensureGsmConn), NetworkManager gsm connections are hardcoded with "ipv6.method": "ignore", preventing modems from acquiring Vodafone CZ's native IPv6 prefix (which bypasses IPv4 CGNAT). 2. Slow Keepalive Interval & Unmatched NAT 5-Tuple: In client/modules/modems/keepalive.ts, KEEPALIVE_INTERVAL_MS defaults to 50_000 ms (50s) and sends UDP packets to 1.1.1.1:53 directly from the modem interface—which exceeds aggressive carrier UDP NAT timers and warms an unrelated NAT entry rather than the active SRTLA flow. 3. Stale nf_conntrack Entries on CGNAT Rotation & Missing IPv6 Tunnel Bypass: Because ctrlirl-coder sends IPv4 SRTLA packets through rltun<R>*<if> → rtltun*<if> → MASQUERADE on wwanX, when Vodafone CZ rotates the modem's external CGNAT IPv4 address at the 30-minute mark:
• Existing nf_conntrack entries on the Relay keep translating packets under the stale/expired NAT state or srtla_rec rejects packets arriving from the new external IPv4 address.
• Even when IPv6 is enabled on the modem, IPv4 packets inside rtltun*<if> cannot traverse IPv6 natively without either 464XLAT (CLAT) or an IPv6 WireGuard egress tunnel per modem leg. 2. Target Files & Scope of Changes

Module File Path Purpose of Change
modems client/modules/modems/modems.ts Enable dual-stack IPv4/IPv6 (ipv6.method: "auto", ipv6.addr-gen-mode: "eui64"), migrate existing GSM profiles, parse IPv6 bearer gateways, and fix IPv4-only interface fallback.
modems client/modules/modems/types.ts Add optional gateway6?: string to ModemInfo.
modems client/modules/modems/keepalive.ts Lower default keepalive interval from 50*000 ms to 15_000 ms and add dual-stack IPv6 keepalive support.
ctrlink_relay client/modules/ctrlink_relay/backend.ts & interfaces.ts Flush nf_conntrack entries for the leg (10.<ns>.<slot+1>.2) on modem IP/reconcile changes, and optionally route rtltun*<if> egress over per-uplink IPv6 WireGuard / CLAT to completely bypass IPv4 CGNAT. 3. Detailed Implementation Instructions

Task 1: Enable Dual-Stack IPv4/IPv6 in client/modules/modems/

1A. client/modules/modems/types.ts

Add gateway6?: string; next to gateway?: string; on the ModemInfo interface.

1B. client/modules/modems/modems.ts

1.  Parse both IPv4 and IPv6 bearer gateways (modemDetails & bearerGateway):
    Replace bearerGateway(detail) (currently using human-readable regex /gateway:\s*(\S+)/ which only captures IPv4) with --output-keyvalue:ts
    async function bearerGateways(
    detail: Record<string, string>,
    ): Promise<{ gateway?: string; gateway6?: string }> {
    const bearer = pickField(detail, "modem.generic.bearers.value[1]")?.match(
    /Bearer\/(\d+)\s*$/,
    )?.[1];
    if (!bearer) return {};
    const bKv = parseKeyvalue(
    await mmcli("-b", bearer, "--output-keyvalue"),
    );
    return {
    gateway: pickField(bKv, "bearer.ipv4-config.gateway"),
    gateway6: pickField(bKv, "bearer.ipv6-config.gateway"),
    };
    }
    Při použití kódu buďte obezřetní.
    In modemDetails(...), assign both:ts
    const gateways = await bearerGateways(detail);
    info.gateway = gateways.gateway;
    info.gateway6 = gateways.gateway6;
    Při použití kódu buďte obezřetní.
2.  Remove -4 flag in modemNetworkIface fallback:
    Change:ts
    await core.run("ip", ["-o", "-4", "addr", "show"], true)
    Při použití kódu buďte obezřetní.
    to:ts
    await core.run("ip", ["-o", "addr", "show"], true)
    Při použití kódu buďte obezřetní.
    so IPv6-only or IPv6-first bearers are still detected.
3.  Enable IPv6 (auto + eui64) in ensureGsmConn (both new and existing profiles):
    • Use "ipv6.addr-gen-mode": "eui64" so Linux does not generate rotating RFC 4941 temporary privacy IPv6 addresses mid-stream.
    • Update existing GSM profiles on sight so previously created "ipv6.method": "ignore" connections are upgraded automatically:
    ts
    if (existing) {
    const modArgs = ["con",
    "modify",
    existing.uuid,
    "ipv4.method",
    "auto",
    "ipv6.method",
    "auto",
    "ipv6.addr-gen-mode",
    "eui64",];
    if (!existing.apn) modArgs.push("gsm.apn", "internet");
    await nmcli(...modArgs);
    return existing.uuid;
    }
    Při použití kódu buďte obezřetní.

        • Update fields for newly created GSM connections:

    ts
    const fields: Record<string, string> = {
    type: "gsm",
    ifname: "",
    autoconnect: "yes",
    "connection.autoconnect-retries": "10",
    "ipv4.method": "auto",
    "ipv6.method": "auto",
    "ipv6.addr-gen-mode": "eui64",
    "gsm.device-id": deviceId,
    "gsm.sim-id": iccid,
    "gsm.apn": donor?.apn ?? "internet",
    "gsm.home-only": "no",
    };
    Při použití kódu buďte obezřetní.

Task 2: Tighten Keepalive Interval & Add IPv6 Probe in client/modules/modems/keepalive.ts

1. Reduce default KEEPALIVE_INTERVAL_MS from 50_000 to 15_000:ts
   "modem-keepalive-ms": {
   type: "number",
   env: "MODEM_KEEPALIVE_MS",
   default: 15_000,
   coerce: integer(5_000),
   },
   Při použití kódu buďte obezřetní.
2. Send IPv6 UDP keepalive when global IPv6 is present on iface:
   In keepalive_udp.ts / keepalive.ts, if iface has a global inet6 address (ip -6 -o addr show dev <iface> scope global), also send a small UDP datagram to 2606:4700:4700::1111 (port 53) bound to that interface so the carrier's IPv6 PDP context and Neighbor Discovery cache remain warm. (Treat IPv6 send failure as non-fatal if the carrier only provisioned IPv4.)

Task 3: Mitigate CGNAT IPv4 Rotation in ctrlink_relay (Relay Box)

Inspect client/modules/ctrlink_relay/backend.ts, interfaces.ts, and packages/udp-relay (or @ctrlirl/udp-relay source) and apply the following two mechanisms:

3A. Flush Stale nf_conntrack Entries on Uplink IP Change / Reconcile

When Vodafone CZ rotates a modem's CGNAT IPv4 address at 30 minutes, continuous UDP traffic from the encoder (10.<ns>.<slot+1>.2) keeps the Linux kernel's nf_conntrack MASQUERADE entry alive with stale state.
• In ctrlink_relay (where interface reconcile / IP change events fire for an active uplink uplink): 1. Look up the encoder's tunnel IP for that leg via encoderVifIp(uplink) (10.<ns>.<slot+1>.2). 2. Flush conntrack entries sourced from that tunnel IP (best-effort, ignore error if conntrack CLI is absent or no entries match):ts
await core.run("conntrack", ["-D", "-s", encoderVifIp(uplink)], true);
Při použití kódu buďte obezřetní. 3. Ensure conntrack is included in client/modules/ctrlink_relay/install/ dependencies if not already installed.

3B. Optional/Recommended: IPv6 Egress Tunnel (WireGuard or 464XLAT) for rtltun\_<if>

Because ctrlirl-coder only speaks IPv4 over rltun<R>_<if>, native IPv6 on wwanX will only carry SRTLA traffic if rtltun_<if>'s policy routing table (table 201+) routes into an IPv6-backed transport:
• Option 1 (464XLAT / clatd): If Vodafone CZ provides NAT64 (64:ff9b::/96), running clatd per modem interface gives wwanX a local clat IPv4 interface translated statelessly over IPv6—completely eliminating carrier IPv4 CGNAT.
• Option 2 (Per-Uplink IPv6 WireGuard Egress on Relay): Bind a WireGuard interface per modem (wg*<uplink>) to the modem's global IPv6 address (gateway6 / inet6 source rule) connecting to the srtla_rec server's public IPv6 address, and point rtltun*<if>'s egress policy table (table 201+) default route through wg\_<uplink>. This encapsulates the encoder's IPv4 SRTLA packets inside IPv6 UDP, making the stream 100% immune to 30-minute IPv4 CGNAT rotations. 4. Verification & Testing Checklist

1. Unit / Integration Tests (test/ & module test/ folders):
   • Update existing modems tests that assert "ipv6.method": "ignore" on newly created nmcli connection add calls to expect "ipv6.method": "auto" and "ipv6.addr-gen-mode": "eui64".
   • Add a unit test verifying bearerGateways parses both bearer.ipv4-config.gateway and bearer.ipv6-config.gateway from --output-keyvalue.
   • Run ./test.sh and bun run biome check (check biome.json formatting/lint rules before finishing).
1. On-Device Verification (Vodafone CZ Modem):
   • Run nmcli -f ipv4,ipv6 connection show <gsm-uuid> and verify ipv6.method: auto and ipv6.addr-gen-mode: eui64.
   • Run ip -6 addr show dev wwan0 and confirm a global 2a00:1028:... (Vodafone CZ) /64 address is assigned alongside 100.64.x.x.
   • Verify modems.keepalive logs show 15000ms interval and no errors.
   • Run a continuous >45-minute SRTLA stream over ctrlink and verify zero stream disconnects across the 30-minute CGNAT boundary.
