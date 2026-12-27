# BEGIN spot-tailscale-pin
# Included in Azure custom-data; never execute the remote, mutable install.sh.
TS_VERSION=1.78.3
case "$(uname -m)" in
  x86_64) TS_ARCH=amd64 ;;
  aarch64|arm64) TS_ARCH=arm64 ;;
  *) echo 'spot-tailscale unsupported architecture' >&2; exit 1 ;;
esac
(
  set -euo pipefail
  work=$(mktemp -d) || exit 1
  trap 'rm -rf "$work"' EXIT
  curl -fsSL --retry 3 --max-time 120 "https://pkgs.tailscale.com/stable/tailscale_${TS_VERSION}_${TS_ARCH}.tgz" -o "$work/tailscale.tgz" || exit 1
  tar -xzf "$work/tailscale.tgz" -C "$work" || exit 1
  dir="$work/tailscale_${TS_VERSION}_${TS_ARCH}"
  v=$("$dir/tailscale" version | head -n 1) || exit 1
  [ "$v" = "$TS_VERSION" ] || exit 1
  v=$("$dir/tailscaled" --version | head -n 1) || exit 1
  [ "$v" = "$TS_VERSION" ] || exit 1
  install -D -m 755 "$dir/tailscale" /usr/local/bin/tailscale || exit 1
  install -D -m 755 "$dir/tailscaled" /usr/local/sbin/tailscaled || exit 1
  cat > /etc/systemd/system/tailscaled.service <<'TS_UNIT' || exit 1
[Unit]
Description=Tailscale node agent
After=network-pre.target NetworkManager.service systemd-resolved.service
Wants=network-pre.target
[Service]
ExecStart=/usr/local/sbin/tailscaled --state=/var/lib/tailscale/tailscaled.state --socket=/run/tailscale/tailscaled.sock --port=41641
Restart=on-failure
RuntimeDirectory=tailscale
StateDirectory=tailscale
[Install]
WantedBy=multi-user.target
TS_UNIT
  systemctl daemon-reload || exit 1
  systemctl enable tailscaled || exit 1
) || { echo 'spot-tailscale pinned install failed' >&2; exit 1; }
# END spot-tailscale-pin
