#!/bin/sh
# Usage: install.sh [interface]
# Without an argument, auto-detects the first physical wired interface that
# is not the default-route uplink. Pass a name explicitly to override.
set -eu

systemctl disable dnsmasq
