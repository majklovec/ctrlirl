rm /etc/netplan/01-eth1.yaml /etc/dnsmasq.d/eth1.conf

netplan apply
systemctl restart dnsmasq
