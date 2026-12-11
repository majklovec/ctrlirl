rm -f /etc/netplan/01-ctrlink-relay.yaml /etc/dnsmasq.d/01-ctrlink-relay.conf

netplan apply
