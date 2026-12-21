# Rendered into user-data. Resolve as root, then install one atomic inet table before
# joining or redeeming. A failed refresh leaves the last complete set in force.
spot_egress() {
  local names
  names=$(jq -er '
    (.gateway.url // .relay | capture("^https://(?<name>[a-z0-9.-]+)$").name) as $relay |
    (.gateway.egress // .egress) as $e |
    (if .gateway.isolated then $e.gcs
     elif .transport == "gateway" then $e.gcs + $e.github + $e.packages
     else $e.github + $e.packages + $e.derp end) + [$relay] |
    select(length > 1 and all(.[]; test("^[a-z0-9][a-z0-9.-]+$"))) | join(" ")' <<<"$offer") || die 2 "Invalid spot endpoints"
  printf "cat >/usr/local/sbin/spot-egress <<'FIREWALL'\n#!/bin/bash\nset -euo pipefail\nnames='%s'\n" "$names"
  cat <<'BOOT'
ips=$({ getent ahostsv4 $names || true; } | awk '$2=="STREAM"{print $1}' | sort -u | paste -sd, -)
[[ $ips =~ ^[0-9.,]+$ ]]
gid=$(getent group spotnotice | cut -d: -f3)
nft -f - <<RULES
add table inet spot
flush table inet spot
table inet spot {
 chain forward { type filter hook forward priority filter; policy drop; }
 chain output {
  type filter hook output priority filter; policy drop;
  oifname "lo" accept
  ct direction reply ct state established accept
  meta skgid $gid ip daddr 169.254.169.254 tcp dport 80 accept
  meta skuid 0 ip daddr 169.254.169.254 tcp dport 80 accept
  meta skuid { 0, "systemd-resolve" } meta l4proto { udp, tcp } th dport 53 accept
  meta skuid 0 udp sport 68 udp dport 67 accept
  ip daddr { 0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 198.18.0.0/15, 224.0.0.0/3 } counter drop
  ip daddr { $ips } tcp dport 443 accept
  counter drop
 }
}
RULES
FIREWALL
(
 chmod 700 /usr/local/sbin/spot-egress || exit 1
 getent group spotnotice >/dev/null || groupadd --system spotnotice || exit 1
 cat >/etc/systemd/system/spot-egress.service <<'UNIT' || exit 1
[Unit]
Wants=network-online.target
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/spot-egress
[Install]
WantedBy=multi-user.target
UNIT
 systemctl enable --now spot-egress.service || exit 1
 systemd-run --on-active=5m --on-unit-active=5m --unit=spot-refresh /usr/local/sbin/spot-egress
) || exit 1
BOOT
}
