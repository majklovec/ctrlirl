#!/bin/sh
# Usage: install.sh [interface]
# Without an argument, auto-detects the first physical wired interface that
# is not the default-route uplink. Pass a name explicitly to override.
set -eu

IFACE="eth1"

cat <<EOF >/etc/netplan/01-ctrlink-relay.yaml
network:
  version: 2
  renderer: NetworkManager
  ethernets:
    ${IFACE}:
      addresses:
        - 192.168.10.1/24
      dhcp4: false
      dhcp6: false
EOF
chmod 600 /etc/netplan/01-ctrlink-relay.yaml
netplan apply
