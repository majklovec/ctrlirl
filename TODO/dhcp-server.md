# Handoff Document — `dhcp_server` Module for `ctrlirl`

**Repository:** `https://github.com/majklovec/ctrlirl`
**Target role:** `ctrlink_relay`
**Author of spec:** (previous session)
**Implementer:** AI agent
**Status:** Ready for implementation

---

## 1. Objective

Add a new optional module `dhcp_server` to the `ctrlirl` project. The module turns a `ctrlink_relay` device into a **DHCP gateway / router** for a LAN segment:

- Configures a LAN interface with a **static IP via netplan**.
- Runs **dnsmasq** in DHCP-only mode (`port=0`, no DNS).
- Configures **nftables NAT** (masquerade from LAN → WAN) plus IPv4 forwarding.
- Exposes a **device status card** on the frontend showing active DHCP leases.
- Default state for the `ctrlink_relay` role: **enabled but toggleable** (`optional-on`).

The module must **not** interfere with any existing DNS service or user-managed firewall rules.

---

## 2. Background & Conventions You Must Follow

Before writing any code, read and mirror these existing modules in the repo. They define the API contracts, file layout, and coding style you must reproduce exactly:

- `client/modules/ssh/` — example of a module that manages a systemd service and uses `core.run()`.
- `client/modules/network/` — example of a module that touches system networking.
- `client/modules/led/` — example of a `device-card` frontend module (status card pattern).
- `client/roles/ctrlink_relay/role.json` — the role manifest you will extend.
- `shared/contracts/backend_module.ts` — the `BackendModule` type contract.
- `shared/contracts/frontend_module.ts` — the `DeviceCardProps` contract.
- `client/backend/module_core.ts` — the `ModuleCore` API (filesystem helpers, `run()`, `pathExists()`, `readFile()`, `writeFile()`).

**Rules:**

1. **Do not invent new `ModuleCore` methods.** If a helper mentioned in this doc does not exist (e.g. `core.pathExists`), use the closest existing alternative (e.g. `core.run("test", ["-f", path], true)`), or add the method to `ModuleCore` with the same shape as other helpers.
2. Match existing **translation key naming**, **configField shape**, and **event/method naming** conventions exactly as seen in existing modules.
3. Match the **import style** and **export style** of existing modules (`export default backendModule`).
4. Where a code snippet below says "_adapt to your framework_", grep the repo for the equivalent pattern in `ssh` or `led` and copy it.
5. All system commands must go through `core.run()` — never `child_process` directly.
6. All file writes must go through `core.writeFile()` — never `fs.writeFile` directly.

---

## 3. Files to Create

Create a new directory `client/modules/dhcp_server/` with the following files:

```
client/modules/dhcp_server/
├── backend.ts
├── frontend.tsx
├── types.ts
└── i18n/
    ├── en.json
    └── cs.json
```

Then modify:

```
client/roles/ctrlink_relay/role.json   # add module with optional-on
```

And if needed:

```
client/backend/module_core.ts          # only if a fs helper is missing
```

---

## 4. `types.ts` — Required Shape

```ts
export interface DhcpServerConfig {
    /** LAN interface name (e.g. "eth1", "br0"). */
    interface: string;
    /** Static IP address to assign to the LAN interface via netplan. */
    staticAddress: string;
    /** Network prefix length (e.g. 24). */
    prefixLength: number;
    /** First DHCP-assignable IP (inclusive). */
    rangeStart: string;
    /** Last DHCP-assignable IP (inclusive). */
    rangeEnd: string;
    /** Lease duration string accepted by dnsmasq (e.g. "12h", "7d"). */
    leaseTime: string;
    /** Optional explicit gateway; empty = dnsmasq uses interface IP. */
    gateway?: string;
    /** Optional DNS server(s) pushed to clients; empty = none. */
    dns?: string;
    /** Optional domain pushed to clients. */
    domain?: string;
    /** Netplan file name, default "90-ctrlirl-dhcp.yaml". */
    netplanFile?: string;
    /** WAN interface for masquerade. Empty = NAT disabled. */
    wanInterface?: string;
    /** Explicit NAT toggle. Default true if wanInterface is set. */
    enableNat?: boolean;
}

export interface DhcpLease {
    /** Unix timestamp of expiry, 0 = infinite/static. */
    expiresAt: number;
    mac: string;
    ip: string;
    hostname: string;
    clientId: string;
}

export interface DhcpServerStatus {
    active: boolean;
    leaseCount: number;
}
```

---

## 5. `backend.ts` — Required Behaviour

### 5.1 Module declaration

```ts
const backendModule: BackendModule<DhcpServerConfig> = {
    kind: "device",
    id: "dhcp_server",
    title: "DHCP Server",
    configFields: [
        /* see §5.7 */
    ],
    methods: [
        "dhcp.start",
        "dhcp.stop",
        "dhcp.status",
        "dhcp.leases",
        "dhcp.nat.status",
    ],
    events: [],
    // lifecycle hooks + RPC methods below
};
```

### 5.2 Constants / file paths

```ts
const CONFIG_PATH = "/etc/ctrlirl/dhcp.conf";
const LEASE_FILE = "/var/lib/ctrlirl/dhcp.leases";
const UNIT_PATH = "/etc/systemd/system/ctrlirl-dhcp.service";
const UNIT_NAME = "ctrlirl-dhcp.service";

const NFT_RULES_PATH = "/etc/ctrlirl/nftables.nft";
const NFT_UNIT_PATH = "/etc/systemd/system/ctrlirl-nftables.service";
const NFT_UNIT_NAME = "ctrlirl-nftables.service";
const NFT_TABLE = "ctrlirl_nat";

const SYSCTL_PATH = "/etc/sysctl.d/90-ctrlirl-dhcp.conf";
const NETPLAN_DIR = "/etc/netplan";
```

### 5.3 dnsmasq config generation

The config **must** contain `port=0` (DHCP only, no DNS) and `bind-dynamic` (avoids conflict with a system-wide dnsmasq instance that may be serving DNS). Validate the generated config with `dnsmasq --test` **before** writing it to `CONFIG_PATH`, to avoid taking down a running instance with a broken config.

```ts
function renderConfig(cfg: DhcpServerConfig): string {
    const lines = [
        "# Generated by ctrlirl module dhcp_server",
        "port=0",
        "bind-dynamic",
        "except-interface=lo",
        "no-resolv",
        "no-hosts",
        `interface=${cfg.interface}`,
        `dhcp-range=${cfg.rangeStart},${cfg.rangeEnd},${cfg.leaseTime}`,
        `dhcp-leasefile=${LEASE_FILE}`,
    ];
    if (cfg.gateway) lines.push(`dhcp-option=3,${cfg.gateway}`);
    if (cfg.dns) lines.push(`dhcp-option=6,${cfg.dns}`);
    if (cfg.domain) lines.push(`domain=${cfg.domain}`);
    return lines.join("\n") + "\n";
}

async function writeConfig(cfg: DhcpServerConfig): Promise<void> {
    const tmp = "/tmp/ctrlirl-dhcp.conf";
    await core.writeFile(tmp, renderConfig(cfg));
    await core.run("/usr/sbin/dnsmasq", ["--test", "--conf-file", tmp]); // throws on failure
    await core.writeFile(CONFIG_PATH, renderConfig(cfg));
    await core.run("rm", ["-f", tmp]);
}
```

### 5.4 dnsmasq systemd unit

Create a **separate** systemd unit (`ctrlirl-dhcp.service`) so we never touch a system-wide `dnsmasq.service`. Run dnsmasq in foreground so systemd tracks it.

```
[Unit]
Description=ctrlirl DHCP server (dnsmasq, DHCP only)
After=network.target
Wants=network.target

[Service]
Type=simple
ExecStartPre=/usr/sbin/dnsmasq --test --conf-file=/etc/ctrlirl/dhcp.conf
ExecStart=/usr/sbin/dnsmasq --keep-in-foreground --conf-file=/etc/ctrlirl/dhcp.conf
Restart=on-failure
RestartSec=2

[Install]
WantedBy=multi-user.target
```

`ensureUnitInstalled()` writes the file **only if absent** (do not clobber user edits unnecessarily), then `systemctl daemon-reload`.

### 5.5 Netplan configuration

Assign a static IP to the LAN interface. Write to `/etc/netplan/<netplanFile>` (default `90-ctrlirl-dhcp.yaml` so it overrides `50-cloud-init.yaml`).

```ts
function renderNetplan(cfg: DhcpServerConfig): string {
    const cidr = `${cfg.staticAddress}/${cfg.prefixLength}`;
    const lines = [
        "network:",
        "  version: 2",
        "  renderer: networkd",
        "  ethernets:",
        `    ${cfg.interface}:`,
        "      dhcp4: false",
        "      dhcp6: false",
        "      addresses:",
        `        - ${cidr}`,
    ];
    if (cfg.gateway) {
        lines.push("      routes:");
        lines.push("        - to: default");
        lines.push(`          via: ${cfg.gateway}`);
    }
    if (cfg.dns) {
        lines.push("      nameservers:");
        lines.push("        addresses:");
        for (const ns of cfg.dns.split(","))
            lines.push(`          - ${ns.trim()}`);
    }
    return lines.join("\n") + "\n";
}

async function applyNetplan(cfg: DhcpServerConfig): Promise<void> {
    const name = cfg.netplanFile || "90-ctrlirl-dhcp.yaml";
    await core.writeFile(`${NETPLAN_DIR}/${name}`, renderNetplan(cfg));
    await core.run("netplan", ["generate"]);
    await core.run("netplan", ["apply"]);
}

async function removeNetplan(cfg: DhcpServerConfig): Promise<void> {
    const name = cfg.netplanFile || "90-ctrlirl-dhcp.yaml";
    const path = `${NETPLAN_DIR}/${name}`;
    if (await core.pathExists(path).catch(() => false)) {
        await core.run("rm", ["-f", path]);
        await core.run("netplan", ["apply"]);
    }
}
```

**Ordering is critical:** netplan **must be applied before dnsmasq starts**, otherwise dnsmasq sees an interface without an IP and `dhcp-range` binding fails.

### 5.6 nftables NAT

**Do not use the global `ip nat` table.** Create an isolated table named `ctrlirl_nat` so we never clobber user rules.

```ts
function renderNftables(cfg: DhcpServerConfig): string {
    const wan = cfg.wanInterface!.trim();
    const lan = cfg.interface.trim();
    return `#!/usr/sbin/nft -f
# Generated by ctrlirl module dhcp_server
table ip ${NFT_TABLE}
delete table ip ${NFT_TABLE}
table ip ${NFT_TABLE} {
    define WAN = ${wan}
    define LAN = ${lan}

    chain postrouting {
        type nat hook postrouting priority srcnat; policy accept;
        oifname $WAN masquerade
    }

    chain forward {
        type filter hook forward priority -10; policy accept;
        iifname $LAN oifname $WAN accept
        iifname $WAN oifname $LAN ct state established,related accept
    }
}
`;
}
```

**Why `priority -10` on forward:** it runs before the standard `filter` chain at `priority 0`, so our `accept` terminates evaluation before a user's `policy drop` can reject. Do not change this priority without good reason.

**Apply safely (two-step):**

```ts
async function applyNftables(cfg: DhcpServerConfig): Promise<void> {
    await core.writeFile(NFT_RULES_PATH, renderNftables(cfg));
    // Best-effort delete of stale table (ignore failure)
    await core
        .run("nft", ["delete", "table", "ip", NFT_TABLE], true)
        .catch(() => {});
    await core.run("nft", ["-c", "-f", NFT_RULES_PATH]); // syntax check
    await core.run("nft", ["-f", NFT_RULES_PATH]);
}

async function removeNftables(): Promise<void> {
    await core
        .run("nft", ["delete", "table", "ip", NFT_TABLE], true)
        .catch(() => {});
    await core.run("rm", ["-f", NFT_RULES_PATH], true).catch(() => {});
}
```

> **Why the two-step delete:** the rendered file begins with `delete table ip ctrlirl_nat`, which fails if the table does not exist. `nft -f` aborts the rest of the file on the first error, so we pre-delete with a tolerated failure to make the operation idempotent.

**Persist across reboot** with a dedicated unit ordered **after** `nftables.service`:

```
[Unit]
Description=ctrlirl nftables rules (NAT for DHCP gateway)
After=nftables.service network-online.target
Wants=nftables.service network-online.target
PartOf=ctrlirl-dhcp.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/sbin/nft -f /etc/ctrlirl/nftables.nft
ExecStop=/usr/sbin/nft delete table ip ctrlirl_nat

[Install]
WantedBy=multi-user.target
```

### 5.7 IPv4 forwarding

```ts
async function enableForwarding(): Promise<void> {
    await core.writeFile(
        SYSCTL_PATH,
        "# Generated by ctrlirl module dhcp_server\nnet.ipv4.ip_forward = 1\n",
    );
    await core.run("sysctl", ["-p", SYSCTL_PATH]);
}

async function disableForwarding(): Promise<void> {
    // Remove our sysctl file only. Do NOT set ip_forward=0 — other modules
    // (WireGuard, containers) may depend on it.
    await core.run("rm", ["-f", SYSCTL_PATH], true).catch(() => {});
}
```

### 5.8 Lifecycle hooks

```ts
async start(config) {
  await applyNetplan(config);                        // 1. LAN IP
  if (config.wanInterface && config.enableNat !== false) {
    await enableForwarding();                        // 2. sysctl
    await ensureNftUnitInstalled();
    await applyNftables(config);                     // 3. NAT rules
    await core.run("systemctl", ["enable", "--now", NFT_UNIT_NAME]);
  }
  await ensureUnitInstalled();
  await writeConfig(config);                         // 4. dnsmasq config
  await core.run("systemctl", ["enable", UNIT_NAME]);
  await core.run("systemctl", ["restart", UNIT_NAME]);
}

async stop(config?) {
  await core.run("systemctl", ["disable", "--now", UNIT_NAME], true).catch(() => {});
  await core.run("systemctl", ["disable", "--now", NFT_UNIT_NAME], true).catch(() => {});
  await removeNftables();
  await disableForwarding();
  if (config) await removeNetplan(config);
}

async configChanged(config) {
  await applyNetplan(config);
  if (config.wanInterface && config.enableNat !== false) {
    await enableForwarding();
    await ensureNftUnitInstalled();
    await applyNftables(config);
    await core.run("systemctl", ["enable", "--now", NFT_UNIT_NAME]);
  } else {
    await core.run("systemctl", ["disable", "--now", NFT_UNIT_NAME], true).catch(() => {});
    await removeNftables();
    await disableForwarding();
  }
  await writeConfig(config);
  if (await isActive()) {
    await core.run("systemctl", ["restart", UNIT_NAME]);
  }
}
```

### 5.9 RPC methods

| Method            | Return type           | Behaviour                                                                                                                |
| ----------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `dhcp.start`      | `{ ok: true }`        | Calls `start(config)` with the supplied config.                                                                          |
| `dhcp.stop`       | `{ ok: true }`        | Calls `stop(config)`.                                                                                                    |
| `dhcp.status`     | `DhcpServerStatus`    | Returns `{ active: boolean, leaseCount: number }`.                                                                       |
| `dhcp.leases`     | `DhcpLease[]`         | Parses `LEASE_FILE` (format: `expiry mac ip hostname clientid`). `hostname === "*"` → `""`. Sorted by IP, numeric-aware. |
| `dhcp.nat.status` | `{ active: boolean }` | `nft list table ip ctrlirl_nat` contains `postrouting`.                                                                  |

Lease parser reference:

```ts
async function readLeases(): Promise<DhcpLease[]> {
    if (!(await core.pathExists(LEASE_FILE).catch(() => false))) return [];
    const raw = await core.readFile(LEASE_FILE).catch(() => "");
    return raw
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => {
            const [exp, mac, ip, hostname, clientId] = line.split(/\s+/);
            return {
                expiresAt: Number(exp) || 0,
                mac: mac || "",
                ip: ip || "",
                hostname: hostname === "*" ? "" : hostname || "",
                clientId: clientId || "",
            };
        })
        .sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
}
```

### 5.10 `configFields`

Use these field keys and defaults (types match existing modules):

| key             | type    | default                | notes                                   |
| --------------- | ------- | ---------------------- | --------------------------------------- |
| `interface`     | string  | `br0`                  | LAN interface                           |
| `staticAddress` | string  | `192.168.10.1`         | IP on LAN                               |
| `prefixLength`  | number  | `24`                   |                                         |
| `rangeStart`    | string  | `192.168.10.100`       |                                         |
| `rangeEnd`      | string  | `192.168.10.200`       |                                         |
| `leaseTime`     | select  | `12h`                  | options: `1h`, `6h`, `12h`, `24h`, `7d` |
| `gateway`       | string  | ``                     | empty = dnsmasq uses interface IP       |
| `dns`           | string  | ``                     |                                         |
| `domain`        | string  | ``                     |                                         |
| `netplanFile`   | string  | `90-ctrlirl-dhcp.yaml` |                                         |
| `wanInterface`  | string  | `eth0`                 | empty = NAT off                         |
| `enableNat`     | boolean | `true`                 |                                         |

Add `help` strings from the spec (see session history) if the framework supports them.

---

## 6. `frontend.tsx` — Status Card

`kind: "device-card"`. Poll `dhcp.status`, `dhcp.leases`, and `dhcp.nat.status` every 5 s.

Requirements:

- Two status dots in the header: one for DHCP (`status.active`), one for NAT (`nat.active`).
- Table columns: **IP**, **MAC**, **Hostname**, **Expires**.
- `expiresAt === 0` renders as `∞`. Expired renders as `expired`. Otherwise `Xh Ym` or `Ym`.
- Empty lease list renders the translated "no leases" string.
- Errors surface in a `.card-error` element; do not throw.

Use the exact component props and pattern from `client/modules/led/frontend.tsx`. Translation keys used:

- `module.dhcp_server.title`
- `module.dhcp_server.no_leases`
- `module.dhcp_server.hostname`
- `module.dhcp_server.expires`
- `module.dhcp_server.nat` (short label for the NAT dot's `title=`)

---

## 7. i18n

`i18n/en.json`:

```json
{
    "module.dhcp_server.title": "DHCP Server",
    "module.dhcp_server.description": "Serves DHCP leases on the selected interface (DNS disabled).",
    "module.dhcp_server.no_leases": "No active leases.",
    "module.dhcp_server.hostname": "Hostname",
    "module.dhcp_server.expires": "Expires",
    "module.dhcp_server.nat": "NAT"
}
```

`i18n/cs.json`:

```json
{
    "module.dhcp_server.title": "DHCP server",
    "module.dhcp_server.description": "Přiděluje DHCP leases na zvoleném rozhraní (bez DNS).",
    "module.dhcp_server.no_leases": "Žádné aktivní leases.",
    "module.dhcp_server.hostname": "Hostname",
    "module.dhcp_server.expires": "Vyprší za",
    "module.dhcp_server.nat": "NAT"
}
```

Match key naming and file layout to other modules in the repo.

---

## 8. Role Manifest Change

Edit `client/roles/ctrlink_relay/role.json`. Add to `requires.modules`:

```json
{ "name": "dhcp_server", "enabled": "optional-on" }
```

**Do not change any other entries.** `optional-on` means the module is enabled by default but can be toggled off by the operator in the Modules panel.

---

## 9. Runtime Prerequisites (documentation only — do not hardcode into module)

The target device must have:

- `dnsmasq` installed (`/usr/sbin/dnsmasq`).
- `nftables` installed (`/usr/sbin/nft`, `nftables.service` present).
- `netplan.io` installed (`/usr/sbin/netplan`), `systemd-networkd` as renderer.
- Directories writable by the backend process (typically root):
    - `/etc/ctrlirl/`
    - `/var/lib/ctrlirl/` — must exist; create the lease file on first start if absent.
    - `/etc/systemd/system/` — for unit drop-ins.
    - `/etc/netplan/`
    - `/etc/sysctl.d/`
- Backend must be able to run (as root or via sudoers): `systemctl`, `netplan`, `nft`, `sysctl`, `dnsmasq`, `rm`.

Add a `Note` in the module's `help` or README (whichever the repo uses) listing these.

---

## 10. Acceptance Criteria

The implementation is accepted when **all** of the following pass:

1. **Registration**
    - `bun run gen:modules` (or `predev`) succeeds and includes `dhcp_server` in generated manifests.
    - `dhcp_server` appears in the Modules panel with a default ON state on a `ctrlink_relay` device.

2. **Start ordering**
    - On module enable, `ip -4 addr show dev <LAN>` shows the configured `staticAddress/prefixLength` **before** `ctrlirl-dhcp.service` becomes active.
    - `/etc/netplan/<netplanFile>` contains the expected YAML.
    - `systemctl is-active ctrlirl-dhcp.service` → `active`.

3. **dnsmasq behaviour**
    - `/etc/ctrlirl/dhcp.conf` contains `port=0`.
    - `dnsmasq --test --conf-file=/etc/ctrlirl/dhcp.conf` → OK.
    - DHCP client on LAN receives an address from `[rangeStart, rangeEnd]`, gateway = `staticAddress`, lease appears in `dhcp.leases` RPC and in the frontend card.
    - A DNS query to the router IP on port 53 is **not** answered by our instance (port 0 ⇒ no DNS).

4. **NAT**
    - `sysctl net.ipv4.ip_forward` → `1` when `enableNat` is true.
    - `nft list table ip ctrlirl_nat` shows `postrouting` and `forward` chains.
    - Traffic from a LAN client to the internet is masqueraded on `$WAN` (verify with `tcpdump -i <WAN> icmp` — src IP is WAN's IP).
    - Return traffic passes (`ct state established,related accept`).
    - `systemctl is-active ctrlirl-nftables.service` → `active (exited)`.
    - On reboot (simulate by `systemctl restart nftables.service && systemctl restart ctrlirl-nftables.service`) rules are restored.

5. **Idempotency**
    - Running `configChanged` twice in a row does not produce errors.
    - Toggling NAT off (`enableNat=false` or clearing `wanInterface`) removes `ctrlirl_nat` table and the sysctl file.

6. **Stop / cleanup**
    - Disabling the module stops both units, deletes the `ctrlirl_nat` table, removes `/etc/sysctl.d/90-ctrlirl-dhcp.conf` and `/etc/netplan/<netplanFile>`, and re-applies netplan.
    - DHCP leases on the LAN expire and clients can re-acquire through another server (i.e. we did not leave a stale DHCP listener).

7. **Frontend**
    - Card renders without JS errors when: no leases, one lease, many leases, when `dhcp.status` errors, when NAT is off.
    - `expiresAt` display matches the format rules in §6.

8. **Non-interference**
    - Running `dhcp_server` alongside a system `dnsmasq.service` (DNS-only) does not stop or alter that service.
    - A pre-existing user `table ip filter` with `policy drop` is not clobbered; established traffic from our module still passes (thanks to `priority -10`).

---

## 11. Testing Checklist

Manual (run on a real device or VM):

```bash
# Manifest generation
bun run gen:modules

# Enable role
bun client/backend/client.ts --role ctrlink_relay

# Verify units
systemctl status ctrlirl-dhcp.service
systemctl status ctrlirl-nftables.service

# Verify interface
ip -4 addr show dev <LAN>
cat /etc/netplan/90-ctrlirl-dhcp.yaml

# Verify dnsmasq
dnsmasq --test --conf-file=/etc/ctrlirl/dhcp.conf
ss -ulpn | grep ':67 '    # dnsmasq listening on UDP/67
ss -ulpn | grep ':53 '    # should NOT show our dnsmasq

# Verify NAT
sysctl net.ipv4.ip_forward
nft list table ip ctrlirl_nat
tcpdump -ni <WAN> icmp     # while pinging 1.1.1.1 from LAN client

# Verify leases
cat /var/lib/ctrlirl/dhcp.leases

# Verify cleanup
# toggle module off, then:
systemctl status ctrlirl-dhcp.service            # inactive
nft list table ip ctrlirl_nat 2>&1 | grep 'No such'  # table gone
test -f /etc/netplan/90-ctrlirl-dhcp.yaml && echo FAIL || echo OK
```

---

## 12. Known Pitfalls / Edge Cases

1. **`nft -f` aborts on first error.** That's why we pre-delete the table before applying (§5.6). Do not remove that step.
2. **`netplan apply` can drop SSH if the changed interface is the management one.** In dev, prefer `netplan try --timeout 30` interactively. In production automation, `netplan apply` is acceptable but document the risk in the module `help`.
3. **`ip_forward` must not be reset to 0 on stop** (§5.7). Other modules or the user may rely on it.
4. **`priority -10` forward chain.** If the user has their own chain at `priority < -10` with `policy drop`, our `accept` won't fire. This is acceptable (user opted into it) but note in `help`.
5. **Interface names.** Validate that `interface` and `wanInterface` are non-empty and distinct before writing netplan/nftables. Return a clear error otherwise.
6. **Lease file must exist before dnsmasq starts**, otherwise dnsmasq may fail depending on version. `start()` should `touch` it if missing.
7. **`optional-on` semantics.** Verify against an existing module that uses `optional-on` (e.g. `ssh`) — do not assume.
8. **`enableNat` default when `wanInterface` is empty.** Spec says: NAT is on only if `wanInterface` is non-empty AND `enableNat !== false`. Empty `wanInterface` ⇒ NAT off regardless of `enableNat`.
9. **`renderConfig()` is called twice in `writeConfig()`.** That's intentional to keep the function pure; do not optimize into a variable that defeats the `--test` validation-before-write guarantee.
10. **Importing `frontend.tsx` into backend bundle.** Make sure `frontend.tsx` is only imported through the framework's frontend registration (as in `led`), not transitively from `backend.ts`.

---

## 13. Out of Scope (do not implement)

- DHCPv6 / RA / `ip6` table NAT.
- Static MAC→IP reservations (`dhcp-host`).
- Restricting masquerade to a subnet (`ip saddr $LAN_NET`) — a possible follow-up, not in scope.
- Manual lease deletion via RPC.
- DNS forwarding (deliberately disabled with `port=0`).
- Any UI for nftables rules beyond the boolean NAT indicator.

---

## 14. Deliverables

A PR containing:

- New directory `client/modules/dhcp_server/` with `backend.ts`, `frontend.tsx`, `types.ts`, `i18n/en.json`, `i18n/cs.json`.
- One-line addition to `client/roles/ctrlink_relay/role.json`.
- (Only if required) new helpers in `client/backend/module_core.ts`, added with the same shape as existing helpers.
- A short `README.md` inside `client/modules/dhcp_server/` documenting the runtime prerequisites from §9.
- Screenshots (or a text description) of the device card in: (a) active with ≥1 lease, (b) NAT off, (c) empty state.

---

## 15. Questions to Resolve During Implementation

If any of the following are unclear after reading the repo, **check existing modules first**; only escalate if no precedent exists:

1. Does `ModuleCore` already expose `pathExists`, `readFile`, `writeFile`? If not, what is the idiomatic replacement used in `ssh`/`network`?
2. What is the exact event/method registration shape (`methods: string[]` vs. a typed map) in `BackendModule`?
3. Does `configChanged` receive the full config, or a diff?
4. What is the exact translation key prefix convention — `module.<id>.<key>` (used above) or `<role>.<module>.<key>`? Match what `ssh` and `led` do.
5. Does the frontend framework use polling per-card, or a shared store? Match `led`.

Follow existing patterns; do not introduce new conventions.

---

**End of handoff.**
