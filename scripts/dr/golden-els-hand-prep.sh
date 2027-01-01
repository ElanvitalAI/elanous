#!/bin/bash
# FIXED-VM-GOLDEN-ELS-SERVER — first boot of a fixed-VM golden (root).
# Bakes the four steps that aws4 (golden 18:18, 12-20) had to do by hand:
#   1. systemd user unit dev.elanous.els.service — elanous side serve --http <tailnet-ip>:8790, linger
#   2. ~/.elanous/els/do-allow.json with the HQ tailnet source (empty file refuses every remote write)
#   3. tailscale --accept-dns=true (MagicDNS for the hand wrapper)
#   4. remote user ubuntu ≠ joosung: /etc/ssh/ssh_config.d/50-elanous-hq.conf
# The tailnet address exists only after the first boot, so (1) fills --http then.
# HQ els/hosts.json stays a person edit (onboard-door). No private keys are written.
set -u
U=${GOLDEN_USER:-example_user}
H=/home/$U
PORT=${GOLDEN_ELS_PORT:-8790}
HQ_SOURCE=${GOLDEN_ELS_HQ_SOURCE:-100.103.223.95}
SSH_USER=${GOLDEN_SSH_USER:-joosung}
# Host names come from the bake (registry role:hq). An empty list writes no Host lines — no machine name in this script.
SSH_HOSTS=${GOLDEN_SSH_HOSTS:-}
UNIT_DIR=$H/.config/systemd/user
UNIT=$UNIT_DIR/dev.elanous.els.service
ALLOW=$H/.elanous/els/do-allow.json
SSH_DROP=/etc/ssh/ssh_config.d/50-elanous-hq.conf
MARKER=$H/.elanous/els/hand-prep.ok

fail(){ echo "ELS-HAND-FAIL $1"; exit 1; }
id -u "$U" >/dev/null 2>&1 || fail "user-missing"
[ -d "$H" ] || fail "home-missing"
uid=$(id -u "$U"); gid=$(id -g "$U")

loginctl enable-linger "$U" || fail "linger"
mkdir -p "$UNIT_DIR" "$H/.elanous/els" /etc/ssh/ssh_config.d
chown "$uid:$gid" "$H/.elanous" "$H/.elanous/els" "$UNIT_DIR" "$(dirname "$UNIT_DIR")"

# (3) MagicDNS before the unit reads the tailnet address.
if command -v tailscale >/dev/null 2>&1; then
  tailscale set --accept-dns=true || fail "accept-dns"
fi
ip=''
if command -v tailscale >/dev/null 2>&1; then
  ip=$(tailscale ip -4 2>/dev/null | head -1 || true)
fi
case "$ip" in
  100.*) ;;
  *) ip=127.0.0.1 ;;
esac

# (1) The unit owns the server. --http is this boot's tailnet address (loopback until tailscale is up).
cat > "$UNIT" <<EOF
[Unit]
Description=elanous side (els) server
After=default.target

[Service]
Type=simple
ExecStart=%h/.local/bin/elanous side serve --http ${ip}:${PORT}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
chown "$uid:$gid" "$UNIT"
chmod 644 "$UNIT"
if command -v systemctl >/dev/null 2>&1; then
  sudo -u "$U" -H XDG_RUNTIME_DIR="/run/user/$uid" systemctl --user daemon-reload || fail "daemon-reload"
  sudo -u "$U" -H XDG_RUNTIME_DIR="/run/user/$uid" systemctl --user enable --now dev.elanous.els.service || fail "unit-start"
fi

# (2) HQ may open panes here. A missing or empty file is a closed door.
printf '{"sources":["%s"]}\n' "$HQ_SOURCE" > "$ALLOW"
chown "$uid:$gid" "$ALLOW"
chmod 600 "$ALLOW"

# (4) The image user is ubuntu; HQ ssh targets log in as joosung. No keys.
{
  echo "# FIXED-VM-GOLDEN-ELS-SERVER — HQ ssh user (image account is $U)"
  for host in $SSH_HOSTS; do
    printf 'Host %s\n  User %s\n' "$host" "$SSH_USER"
  done
} > "$SSH_DROP"
chmod 644 "$SSH_DROP"

grep -q "side serve --http ${ip}:${PORT}" "$UNIT" || fail "unit-http"
grep -q "$HQ_SOURCE" "$ALLOW" || fail "do-allow"
grep -q "User $SSH_USER" "$SSH_DROP" || fail "ssh-user"
printf 'ok %s %s\n' "$ip" "$PORT" > "$MARKER"
chown "$uid:$gid" "$MARKER"
echo "ELS-HAND-OK http=${ip}:${PORT} source=${HQ_SOURCE} ssh-user=${SSH_USER}"
