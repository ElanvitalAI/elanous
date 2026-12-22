# Rendered into user-data. Resolve as root, then install one atomic inet table before
# joining or redeeming. A failed refresh leaves the last complete set in force.
# The relay names of the policy regions from Tailscale's published map, one line. Only Tailscale's own numbered relay names on 443 pass.
spot_relays() {
  local e url
  e=$(jq -c '.gateway.egress // .egress' <<<"$offer"); url=$(jq -r '.derp_map // empty' <<<"$e"); [[ $url == https://* ]] || return 1
  curl -fsS --max-time 15 "$url" 2>/dev/null | jq -er --argjson e "$e" '
    [.Regions[] | select(.RegionCode as $c | $e.derp_regions | index($c)) | .Nodes[] | select(.STUNOnly != true and (.DERPPort // 443) == 443)
      | .HostName | select(test("^derp[0-9]+[a-z]?[.]tailscale[.]com$"))] | unique | select(length > 0) | join(" ")' 2>/dev/null
}
spot_egress() {
  local names hq live=''; RELAYS=none
  hq=$(jq -r '.hqRelay // empty' <<<"$offer"); [[ -z $hq || $transport == tailnet && $hq =~ ^100(\.[0-9]{1,3}){3}:[0-9]{2,5}$ ]] || die 2 "Invalid HQ relay address"
  if [[ $transport == tailnet ]]; then if live=$(spot_relays); then RELAYS=map; else RELAYS=list live=''; fi; fi
  names=$(jq -er --arg live "$live" '
    (.gateway.url // .relay | capture("^https://(?<name>[a-z0-9.-]+)$").name) as $relay |
    (.gateway.egress // .egress) as $e |
    (if .gateway.isolated then $e.gcs
     elif .transport == "gateway" then $e.gcs + $e.github + $e.packages
     else $e.github + $e.packages + (if $live == "" then $e.derp
       else ($e.derp | map(select(test("^derp[0-9]") | not))) + ($live | split(" ")) end) end) + [$relay] |
    select(length > 1 and all(.[]; test("^[a-z0-9][a-z0-9.-]+$"))) | join(" ")' <<<"$offer") || die 2 "Invalid spot endpoints"
  printf "cat >/usr/local/sbin/spot-egress <<'FIREWALL'\n#!/bin/bash\nset -euo pipefail\nnames='%s'\nhq='%s'\n" "$names" "$hq"
  cat <<'BOOT'
# SPOT-EGRESS-KEEPS-LIVE-ADDRESSES: DNS hands out a few of a name's addresses at a time. Dropping the others on every refresh cut live
# connections (12-22: the tailnet control link stalled for 4-33 min, and a healthy spot was retired). Keep what these names gave in the last hour.
seen=/run/spot-egress.seen; now=$(date +%s); touch "$seen"
{ { getent ahostsv4 $names || true; } | awk -v n="$now" '$2=="STREAM"{print $1, n}'; cat "$seen"; } |
  awk -v from="$((now - 3600))" '$1 ~ /^[0-9.]+$/ && $2 > from && !had[$1]++' >"$seen.new"
mv "$seen.new" "$seen"
ips=$(awk '{print $1}' "$seen" | sort -u | paste -sd, -)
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
  ${hq:+ip daddr ${hq%:*} tcp dport ${hq#*:} accept}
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
