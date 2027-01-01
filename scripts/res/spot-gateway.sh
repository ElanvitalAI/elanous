# Sourced by spot-actuator. Only HQ talks to the relay's private management host.
# One plain value of the pull road's policy, the file spot-hq.ts reads too.
pull_road() { sed -n "s/^$1: //p" "$HERE/../../graphs/policies/spot-pull.yaml"; }
# A question that changes nothing is asked a second time. HQ is busy, and two of three starts were given up because one such
# question had no answer (12-29); minutes later the same question was answered in 1 to 12 s.
twice() { local n out; for n in 1 2; do out=$("$@") && { printf '%s' "$out"; return 0; }; done; return 1; }
gateway_admin() {
  local admin cli; admin=$(j .gateway.admin); cli=$(pull_road admin_cli)
  [[ $admin =~ ^([a-z_][a-z0-9_-]*@)?[a-zA-Z0-9][a-zA-Z0-9._-]*$ && $cli =~ ^[a-zA-Z0-9_~./-]+(\ [a-zA-Z0-9_~./-]+)*$ && $cli != *..* ]] || return 2
  timeout 25 ssh -o BatchMode=yes -o ConnectTimeout=6 "$admin" "$cli" grant spot "$@"
}

gateway_boot() {
  local relay allowed rules
  relay=$(j .gateway.url); group=$(j .gateway.group); family=$(j .gateway.family)
  [[ $prov == aws && $market == spot && $(j .fixed) != true && $relay =~ ^https://[a-z0-9.-]+$ &&
     $group =~ ^sg-[a-f0-9]+$ && $family =~ ^[a-zA-Z0-9_-]+$ && $user =~ ^[a-z_][a-z0-9_-]*$ ]] || die 2 "invalid gateway configuration"
  [[ -r $HERE/spot-notice-watch.sh ]] || die 2 "watcher missing"
  account=$(twice timeout 45 aws sts get-caller-identity --query Account --output text) || die 1 "AWS did not say twice which account this is"
  [[ $account =~ ^[0-9]{12}$ ]] || die 2 "invalid AWS account"
  # Dedicated customer-managed prefix lists, maintained by ops. No default IPv4/IPv6, SG peers or inbound.
  # Only the list of the store in use; the group must hold exactly these.
  allowed=$(jq -ce '(.gateway.store // "gcs") as $store | select($store == "gcs" or $store == "s3") |
    (if .gateway.isolated then [$store,"relay"] else ["bun",$store,"github","npm","relay"] end) as $keys | .gateway.prefixes as $p |
    [$keys[] | $p[.] // ""] | select(all(.[]; test("^pl-[a-f0-9]+$"))) | unique' <<<"$offer") || die 2 "gateway prefix lists missing"
  rules=$(twice timeout 45 aws ec2 describe-security-groups --region "$region" --group-ids "$group" --output json) || die 1 "gateway security group unreadable"
  jq -e --argjson allowed "$allowed" '.SecurityGroups | length == 1 and (.[0] |
    .IpPermissions == [] and all(.IpPermissionsEgress[]; .IpProtocol == "tcp" and .FromPort == 443 and .ToPort == 443 and
      .IpRanges == [] and .Ipv6Ranges == [] and .UserIdGroupPairs == []) and
    ([.IpPermissionsEgress[].PrefixListIds[].PrefixListId] | unique) == $allowed)' <<<"$rules" >/dev/null || die 2 "unsafe gateway security group"
  # S3 gives a new handful of addresses every few seconds, so the machine's own firewall takes the published ranges of that list, not the name.
  if [[ $(j .gateway.store) == s3 ]]; then
    STORE_RANGES=$(twice timeout 45 aws ec2 get-managed-prefix-list-entries --region "$region" --prefix-list-id "$(j .gateway.prefixes.s3)" --output json |
      jq -er '[.Entries[].Cidr | select(test("^[0-9]{1,3}(\\.[0-9]{1,3}){3}/[0-9]{1,2}$"))] | select(length > 0) | join(", ")') || die 1 "the address ranges of the file store are unreadable"
  fi
  twice gateway_admin status preflight >/dev/null || die 1 "gateway admin unavailable"
  if jq -e '.gateway.userData | type == "string"' <<<"$offer" >/dev/null; then
    jq -r '.gateway.userData' <<<"$offer" > "$boot" || die 1 "turnkey user-data unavailable"
    return
  fi
  # `fetched`: an ordinary worker image. It takes today's source and program from the bucket like every other spot and keeps nothing it was made with.
  local fetched='' remote='' mirror
  if [[ $(j .gateway.boot) == fetched ]]; then
    fetched=1; bucket=$(j .joinBucket); mirror=$(pull_road source_mirror)
    [[ -n $bucket && -n $(j .hqRepo) && $mirror =~ ^[A-Za-z0-9._][A-Za-z0-9._/-]*$ && $(j .gateway.origin) =~ ^https://[A-Za-z0-9./_-]+$ ]] || die 2 "invalid gateway source"
    worker_files
    [[ -n $source && $(jq 'length' <<<"${pack:-[]}") -gt 0 ]] || { [[ -z $pack_unread ]] || die 1 "the bucket with the ready made program did not answer twice"; die 1 "no ready made program in the bucket for this commit yet"; }
    remote=$(sed -n "/<<'REMOTE'\$/,/^REMOTE\$/p" "$HERE/spot-source.sh" | sed '1d;$d'); [[ -n $remote ]] || die 1 "source steps missing"
  fi
  {
    printf '#!/bin/bash\n'
    if [[ -n $fetched ]]; then
      printf 'U=%q; HN=%q\nHD=$(getent passwd "$U" | cut -d: -f6)\nhostnamectl set-hostname "$HN"\n' "$user" "$host"
      cat <<'CLEAN'
# No door in, and no login the image may have been made with. Whatever cannot be removed ends the boot, so the machine never joins.
systemctl mask --now ssh.socket ssh.service sshd.service tailscaled.service
for old in /var/lib/tailscale "$HD/.ssh" /root/.ssh "$HD"/.git-cred* "$HD/.gitconfig" "$HD/.netrc" "$HD/.config/gh" "$HD/.config/gcloud" "$HD/.aws" "$HD/.codex/auth.json" \
  "$HD"/.claude/.cred* "$HD"/.cache/elanous_brain* "$HD/.elanous/secrets" "$HD/.elanous/secrets.json"; do rm -rf "$old"; [ ! -e "$old" ] || exit 1; done
install -d -m 700 -o "$U" -g "$U" "$HD/.elanous" "$HD/.elanous/spot"
CLEAN
      worker_installs
      printf 'wait "$SOURCE_JOB" "$PACK_JOB"\n[ -z "${TDB_JOB:-}" ] || wait "$TDB_JOB"\n'
      bash "$HERE/spot-pack.sh" boot take "$want" "$src" <<<"$pack" | sed '/systemd-run --quiet --unit elanous-spot-pack/d'
      printf '[ -s "$PACK/pack" ] || { echo "spot-gateway: $(cat "$PST")"; exit 1; }\nchown "$U:$U" "$PACK"/*\ncat > /run/spot-source <<\x27SOURCE\x27\n%s\nSOURCE\nchmod 644 /run/spot-source\n' "$remote"
      printf 'sudo -u "$U" env HOME="$HD" bash "$PACK/take" "$PACK/pack" %s %s; grep -q "^ok " "$PST" || { echo "spot-gateway: $(cat "$PST")"; exit 1; }\n' "$want" "$src"
      # The sandbox of a command comes in the pack: this road closes Ubuntu's package servers.
      printf 'command -v bwrap >/dev/null || [ ! -s "$HD/.elanous/spot/bwrap" ] || install -m 755 "$HD/.elanous/spot/bwrap" /usr/local/bin/bwrap\nfor t in rg zsh bwrap; do command -v $t >/dev/null || echo "spot-gateway: this machine has no $t"; done\necho "spot-gateway: bun $("$HD/.bun/bin/bun" --version 2>&1 | head -1)"\n'
      printf 'sudo -u "$U" env HOME="$HD" bash /run/spot-source %s %s || { echo "spot-gateway: no source"; exit 1; }\n' "$mirror" "$(j .gateway.origin)"
      printf 'set -eu\ncommand -v nft >/dev/null\n'
    else
      printf 'set -eu\nsystemctl mask --now ssh.socket ssh.service sshd.service\n'
    fi
    spot_egress
    printf 'RELAY=%q\n' "$relay"
    cat <<'VITALS'
# Nobody logs in here, so the machine says how it is on its console, which the cloud keeps readable even when the worker is silent. Numbers only.
install -m 755 /dev/stdin /usr/local/bin/spot-vitals <<'SAY'
#!/bin/bash
of() { systemctl show spot-cell -p "$1" --value; }
echo "spot-vitals $(date -u +%FT%TZ) up_s=$(cut -d. -f1 /proc/uptime) load=$(cut -d' ' -f1 /proc/loadavg) free_mb=$(awk '/^MemAvailable/ {print int($2/1024)}' /proc/meminfo) disk=$(df --output=pcent / | tail -1 | tr -d ' ') worker=$(of ActiveState) exit=$(of ExecMainStatus)" > "${1:-/dev/console}"
# A worker that fell, and every worker in its first minutes, also says whether it reaches the relay and its own last words. Code lines, addresses with a signature and long strings stay out.
[ -n "${2:-}" ] || [ "$(of ActiveState)" != active ] || exit 0
host=${RELAY#https://}
{ echo "spot-worker starts=$(( $(of NRestarts) + 1 )) result=$(of Result) name=$(runuser -u "$(of User)" -- getent ahostsv4 "$host" | awk 'NR==1 {print $1}') relay=$(runuser -u "$(of User)" -- curl -s -o /dev/null -m 8 -w '%{http_code} %{errormsg}' "$RELAY/" 2>/dev/null)"
  journalctl -u spot-cell -o cat -n 60 --no-pager 2>/dev/null | grep -vE '^ *([0-9]+ \||\^)|^ *$|spot-cell\.service' | sed -E 's/[?][^ ]*/?/g; s/[A-Za-z0-9_+=-]{32,}/(long)/g' | cut -c1-180 | tail -8 | sed 's/^/spot-worker: /'
} >> "${1:-/dev/console}"
SAY
systemd-run --quiet --unit=spot-vitals --on-active=300 --on-unit-active=300 -E RELAY="$RELAY" /usr/local/bin/spot-vitals || true
VITALS
    printf 'install -m 755 /dev/stdin /usr/local/bin/spot-notice <<\x27WATCH\x27\n'
    cat "$HERE/spot-notice-watch.sh"
    printf '\nWATCH\nsystemd-run --uid=%s --gid=spotnotice --unit=spot-notice /usr/local/bin/spot-notice %s aws\n' "$user" "$host"
    printf 'hd=$(getent passwd %s | cut -d: -f6)\n' "$user"
    cat <<'IDENTITY'
umask 077
base=http://169.254.169.254/latest
session=$(curl -fsS -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 60' "$base/api/token")
for part in document pkcs7; do
  curl -fsS -H "X-aws-ec2-metadata-token: $session" "$base/dynamic/instance-identity/$part" > "/run/spot-$part"
done
jq -n --rawfile document /run/spot-document --rawfile pkcs7 /run/spot-pkcs7 '{document:$document,pkcs7:$pkcs7}' >/run/spot-id
rm -f /run/spot-document /run/spot-pkcs7
IDENTITY
    if [[ -n $fetched ]]; then
      printf 'sudo -u %s env HOME="$hd" PATH="$hd/.bun/bin:$PATH" "$hd/.local/share/elanous/bin/elanous" --version\n' "$user"
    else
      printf 'sudo -u %s env PATH="$hd/.bun/bin:$PATH" bash "$hd/.local/share/elanous/prewarm.sh" verify "$hd"\n' "$user"
    fi
    # The arm image has its user in the docker group, and who may ask docker is root on the machine (seen 12-29).
    printf 'for g in docker lxd; do gpasswd -d %s "$g" >/dev/null 2>&1 || true; done\n' "$user"
    # OOMPolicy: without it one job process killed for lack of memory ends the whole worker, and a machine joins only once.
    printf 'systemd-run --service-type=exec -p OOMPolicy=continue -p StandardInput=file:/run/spot-id --uid=%s --unit=spot-cell -p NoNewPrivileges=yes -p Restart=on-failure -p RestartSec=15 -p StartLimitIntervalSec=900 -p StartLimitBurst=30 -E SPOT_ID_STDIN=1 -p RuntimeDirectory=elanous -p RuntimeDirectoryMode=0700 "$hd/.local/share/elanous/bin/elanous" grant spot-cell %s %s/v1/spot/nonce\n' "$user" "$relay" "$relay"
    # The identity stays for a restart of the worker. Only root reads it, and root can ask the cloud for it anyway.
    printf 'systemd-run --quiet --unit=spot-first-minutes -E RELAY="$RELAY" bash -c "for i in 1 2 3 4 5 6 7 8; do sleep 20; /usr/local/bin/spot-vitals /dev/console first; done" || true\n'
  } > "$boot" || die 1 "gateway bootstrap failed"
}

gateway_expect() {
  [[ $iid =~ ^i-[a-f0-9]+$ ]] || die 1 "missing launch id"
  jq -c --arg iid "$iid" --arg account "$account" '{instanceId:$iid,accountId:$account,region,pool:(if .gateway.isolated then "high-risk" else .id end),roles:.gateway.roles}' <<<"$offer" |
    gateway_admin expect || die 1 "gateway registration failed for $iid"
}

gateway_status() {
  local instance; instance=$(j .instanceId)
  [[ $instance =~ ^i-[a-f0-9]+$ ]] || return 2
  gateway_admin status "$instance"
}
