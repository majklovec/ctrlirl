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

cat <<EOF >/etc/dnsmasq.d/01-ctrlink-relay.conf
interface=${IFACE}
bind-interfaces
dhcp-range=192.168.10.100,192.168.10.199,255.255.255.0,12h
dhcp-option=option:router,192.168.10.1
dhcp-option=option:dns-server,1.1.1.1,8.8.8.8
EOF

ip link set "$IFACE" up

# netplan/NetworkManager applies the address asynchronously; dnsmasq with
# bind-interfaces fails to start until ${IFACE} actually has 192.168.10.1.
i=0
while ! ip -4 -o addr show dev "$IFACE" | grep -q '192\.168\.10\.1/'; do
	i=$((i + 1))
	if [ "$i" -ge 30 ]; then
		echo "ctrlink_relay: ${IFACE} did not get 192.168.10.1 within 30s." >&2
		exit 1
	fi
	sleep 1
done

systemctl restart dnsmasq
