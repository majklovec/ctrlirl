rm /etc/netplan/01-eth1.yaml /etc/dnsmasq.d/01-eth1.conf

systemctl restart dnsmasq
netplan apply
