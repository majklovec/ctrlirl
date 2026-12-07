cat <<'EOF' >/etc/netplan/01-eth1.yaml
network:
  version: 2
  renderer: NetworkManager
  ethernets:
    eth1:
      addresses:
        - 192.168.10.1/24
      dhcp4: false
      dhcp6: false
EOF
chmod 600 ./etc/netplan/*
netplan apply

cat <<'EOF' >/etc/dnsmasq.d/01-eth1.conf
interface=eth1
bind-interfaces
dhcp-range=192.168.10.100,192.168.10.199,255.255.255.0,12h
dhcp-option=option:router,192.168.10.1
dhcp-option=option:dns-server,1.1.1.1,8.8.8.8
EOF

systemctl restart dnsmasq
