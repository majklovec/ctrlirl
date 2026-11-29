#!/bin/sh
set -eu

fail() {
	printf 'encoder: %s\n' "$*" >&2
	exit 1
}

if [ "$#" -gt 1 ]; then
	fail "usage: install.sh [amd64|arm64]"
fi
if [ "$#" -eq 1 ]; then
	case "$1" in
	amd64 | arm64) ;;
	*) fail "unsupported architecture '$1' (expected amd64 or arm64)" ;;
	esac
fi

# ctrlirl-coder bonds the uplinks itself (built-in SRTLA sink); no srtla_send is needed.
sh "$(dirname "$0")/install-coder.sh"

echo "Stopping existing belaUI (if present)"
pkill belaUI || true
systemctl stop belaUI.socket || true
systemctl stop belaUI.service || true
systemctl disable belaUI.socket || true
systemctl disable belaUI.service || true
rm -f /etc/systemd/system/belaUI.service || true
rm -f /etc/systemd/system/belaUI.socket || true
