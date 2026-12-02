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
