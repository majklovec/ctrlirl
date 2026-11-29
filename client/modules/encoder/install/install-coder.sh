#!/bin/sh
set -eu

fail() {
	printf 'encoder: %s\n' "$*" >&2
	exit 1
}

compatible() {
	help=$("$1" --help 2>&1) &&
		printf '%s\n' "$help" | grep -q -- '--av-delay-ms' &&
		printf '%s\n' "$help" | grep -q -- '--unmanaged-bitrate'
}

if [ -n "${ENCODER_BIN:-}" ]; then
	compatible "$ENCODER_BIN" || fail "ENCODER_BIN '$ENCODER_BIN' is not a compatible ctrlirl-coder"
	exit 0
fi
if command -v ctrlirl-coder >/dev/null 2>&1 && compatible ctrlirl-coder; then
	exit 0
fi
if [ "${CTRLIRL_INSTALL_ROOT:-${CTRLIRL_ROOT_OVERRIDE:-/}}" != / ]; then
	fail "cannot install ctrlirl-coder with a non-default install root"
fi

arch=$(dpkg --print-architecture)
case "$arch" in
amd64 | arm64) ;;
*) fail "unsupported ctrlirl-coder architecture '$arch' (expected amd64 or arm64)" ;;
esac
tmpdir=$(mktemp -d "${TMPDIR:-/tmp}/ctrlirl-coder.XXXXXXXX")
cleanup() {
	rm -f -- "$tmpdir/ctrlirl-coder.deb" "$tmpdir/release.json" "$tmpdir/url" \
		"$tmpdir/checksum" "$tmpdir/ctrlirl-coder" "$tmpdir/libsrt.so.1.5"
	rmdir -- "$tmpdir"
}
trap cleanup 0
trap 'exit 1' HUP INT TERM

download() {
	curl -fsSL --retry 2 --connect-timeout 15 --max-time 180 \
		--proto '=https' --proto-redir '=https' -o "$1" "$2"
}

deb="$tmpdir/ctrlirl-coder.deb"
if [ -n "${CTRLIRL_CODER_DEB:-}" ]; then
	cp -- "$CTRLIRL_CODER_DEB" "$deb"
else
	download "$tmpdir/release.json" https://api.github.com/repos/majklovec/ctrlirl-coder/releases/latest ||
		fail "could not fetch the latest ctrlirl-coder release"
	jq -er --arg arch "$arch" '
		[.assets[] | select(.name | startswith("ctrlirl-coder_") and endswith("_" + $arch + ".deb"))]
		| if length == 1 then .[0] else error("expected one matching Debian asset") end
		| .browser_download_url
		| select(test("^https://github[.]com/majklovec/ctrlirl-coder/releases/download/[^/]+/ctrlirl-coder_[^/]+[.]deb$"))
	' "$tmpdir/release.json" >"$tmpdir/url" || fail "no unambiguous ctrlirl-coder package for $arch"
	download "$deb" "$(cat "$tmpdir/url")" || fail "could not download ctrlirl-coder"
	jq -er --arg url "$(cat "$tmpdir/url")" '
		.assets[] | select(.browser_download_url == $url) | .digest
		| select(test("^sha256:[0-9a-f]{64}$")) | ltrimstr("sha256:") + "  ctrlirl-coder.deb"
	' "$tmpdir/release.json" >"$tmpdir/checksum" || fail "missing ctrlirl-coder package checksum"
	(cd "$tmpdir" && sha256sum --check checksum) || fail "ctrlirl-coder package checksum did not match"
fi

if [ "$(dpkg-deb -f "$deb" Package)" != ctrlirl-coder ] ||
	[ "$(dpkg-deb -f "$deb" Architecture)" != "$arch" ]; then
	fail "wrong Debian package or architecture for ctrlirl-coder"
fi
dpkg-deb --fsys-tarfile "$deb" | tar -xf - -C "$tmpdir" --strip-components=4 \
	./usr/local/bin/ctrlirl-coder ./usr/local/bin/libsrt.so.1.5 ||
	fail "could not extract ctrlirl-coder from package"
compatible "$tmpdir/ctrlirl-coder" ||
	fail "package must provide ctrlirl-coder with --av-delay-ms and --unmanaged-bitrate; check runtime libraries or set CTRLIRL_CODER_DEB to a compatible local build"
chmod 0755 "$tmpdir"
chmod 0644 "$deb"
apt-get install -y --reinstall --no-install-recommends "$deb" || fail "could not install ctrlirl-coder"
compatible ctrlirl-coder || fail "compatible ctrlirl-coder not found on PATH after installation"
