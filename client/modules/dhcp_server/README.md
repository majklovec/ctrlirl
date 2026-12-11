# dhcp_server module

Turns the box into a DHCP gateway / router for a LAN segment:
- configures the LAN interface with a static IP via **netplan**,
- runs **dnsmasq** in DHCP-only mode (`port=0`, no DNS) under a dedicated
  `ctrlirl-dhcp.service`,
- sets up NAT (masquerade LAN → WAN) in an isolated nft table `ctrlirl_nat`
  plus IPv4 forwarding, and
- shows the active leases on a device card.

Default on the `ctrlink_relay` role (`optional-on`): enabled by default,
toggleable in the Modules panel.

## Runtime prerequisites (not installed by the module)

- `dnsmasq` (`/usr/sbin/dnsmasq`)
- `nftables` (`/usr/sbin/nft`, `nftables.service` present)
- `netplan.io` with `NetworkManager` as renderer (the boxes run NetworkManager,
  matching the ctrlink_relay install layout) (`/usr/sbin/netplan`)
- directories writable by the backend process (typically root): `/etc/ctrlirl/`,
  `/var/lib/ctrlirl/`, `/etc/systemd/system/`, `/etc/netplan/`, `/etc/sysctl.d/`
- the backend must be able to run, as root or via sudoers: `systemctl`,
  `netplan`, `nft`, `sysctl`, `dnsmasq`, `rm`

## Non-interference notes

- A separate dnsmasq config (`/etc/ctrlirl/dhcp.conf`) and systemd unit —
  a system-wide `dnsmasq.service` (e.g. DNS) is never touched.
- `port=0` disables DNS on our instance; `bind-dynamic` avoids clashes with
  another dnsmasq holding an interface.
- NAT lives in its own `table ip ctrlirl_nat` (`/etc/ctrlirl/nftables.nft`,
  `ctrlirl-nftables.service`), never in the user's `filter`/`nat` tables. Its
  forward chain runs at `priority -10`, before the standard `filter` chain —
  a user chain at an even lower priority with `policy drop` still wins
  (documented trade-off).
- Stopping the module removes our netplan file and the sysctl file but never
  sets `net.ipv4.ip_forward = 0` — other modules may depend on it.
- `netplan apply` can drop SSH briefly if the changed interface is the
  management one.

## System files owned by the module

| Path                                           | Purpose                                                   |
| ---------------------------------------------- | --------------------------------------------------------- |
| `/etc/ctrlirl/dhcp.conf`                       | dnsmasq config (validated with `--test` before overwrite) |
| `/var/lib/ctrlirl/dhcp.leases`                 | dnsmasq lease file                                        |
| `/etc/systemd/system/ctrlirl-dhcp.service`     | the dnsmasq unit (written only if absent)                 |
| `/etc/systemd/system/ctrlirl-nftables.service` | restores the NAT table at boot (written only if absent)   |
| `/etc/ctrlirl/nftables.nft`                    | the `ctrlirl_nat` ruleset                                 |
| `/etc/sysctl.d/90-ctrlirl-dhcp.conf`           | enables IPv4 forwarding                                   |
| `/etc/netplan/90-ctrlirl-dhcp.yaml`            | static LAN address (name configurable)                    |
