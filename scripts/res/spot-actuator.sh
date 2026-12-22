#!/usr/bin/env bash
# spot-actuator.sh <step> <host> [json] — the ONE seam through which the guardian spot-worker graphs touch the cloud
# (GUARDIAN-SPOT-WORKERS · src/res-graphs/spot-workers.ts · policy graphs/policies/guardian-spot-workers.yaml).
# Sims and the test universe set ELANOUS_SPOT_ACTUATOR to a fake. Every step prints ONE JSON object on its last stdout line.
#
#   price     <host> <offer-json>  → {"usd":<spot $/h now>|null}  (aws: describe-spot-price-history · gcp: null = the policy cap stands)
#   quota     -    <offer-json>  → {pool,available,units} · cloud CPU headroom and cost of one offer
#   launch    <host> <offer-json>  → {"instanceId","publicIp","zone","type","market"} · exit 4 = no stock / price, exit 6 = quota rejected
#                                    Instances carry tag/label owner=guardian-spot ⊕ elanous-host=<host> (the ownership mark).
#                                    The boot script (aws user-data · gcp startup-script) sets the hostname, adds the HQ ⊕ worker-mesh
#                                    public keys (WORKER-HOST-SSH-MESH-20261204) and joins the tailnet with a fresh identity
#                                    (policy-named secret from `eln secret env` → stdin → one private S3 object · the boot script gets a
#                                    15-min presigned URL only · never in user-data/metadata · never argv · never printed).
#   join      <host> <offer-json>  → {"tailnetIp"} · waits for the node on the tailnet, writes the HQ ssh alias, starts the notice watcher.
#   version   <host>               → {"eln"} — the installed eln runs (spot onboarding catch-up = the daily golden image)
#   auth      <host>               → {"repo":"ok"} — the repository remote answers from the worker
#   smoke|task <host> <json .tests> → one real task: origin/main worktree ⊕ bun install ⊕ the focused test(s) · exit 1 = RED
#   notice    <host>               → the worker's ~/.elanous/spot/notice.json or {"notice":null} · exit 5 = host unreachable
#   cloud     <host> <offer-json>  → {"state":"running|stopping|terminated|gone|…","reason":"…"} (cloud API · read-only)
#   simulate  <host>               → asks the watcher on the worker to write a sim notice (live drill · source "sim")
#   terminate <host> <offer-json>  → deletes the instance ONLY when it carries owner=guardian-spot ⊕ elanous-host=<host> · exit 3 = refused
#   list      -    <offer-json>    → {"instances":[{host,instanceId,state,type,zone}]} of owner=guardian-spot in that provider
#
# ⛔ Never touches an instance without the owner=guardian-spot mark (ownership guard · cloud-vm.sh hosts are never here).
# ⛔ No pkill. Secrets never printed, never in argv.
set -u
export PATH=${ELANOUS_CLOUD_CLI_DIR:+$ELANOUS_CLOUD_CLI_DIR:}$HOME/.bun/bin:$HOME/.local/bin:$HOME/.local/share/elanous/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/snap/bin
step=${1:?step}; host=${2:?host}; offer=${3:-'{}'}
OWNER=guardian-spot
HERE=$(cd "$(dirname "$0")" && pwd)
SSHCFG=$HOME/.ssh/config
j() { jq -r "$1 // empty" <<<"$offer"; }
prov=$(j .provider); zone=$(j .zone); type=$(j .type); market=$(j .market); family=$(j .imageFamily)
fixed_name() { [[ $(j .fixed) == true && $market == on-demand && $prov =~ ^(aws|gcp|azure)$ && ( $host =~ ^${prov}[1-9][0-9]*$ || $host =~ ^fixed-${prov}-[a-z0-9-]{3,40}$ ) ]]; }
region=$(j .region); gproj=$(j .project); gsa=$(j .impersonate); user=$(j .user)
[[ -n $user ]] || user=ubuntu
KEY=$(j .sshKey); KEY=${KEY/#\~/$HOME}; [[ -n $KEY ]] || KEY=$HOME/.ssh/id_ed25519   # the HQ key the workers already trust (policy providers.ssh_key)
JOIN_REGION=$(j .joinRegion); [[ -n $JOIN_REGION ]] || JOIN_REGION=$region
# the one-time tailnet join key object(s) of a host (spot-join/<host>/) — deleted at join, on a failed launch and at terminate
join_key_drop() { local b; b=$(j .joinBucket); [[ -n $b ]] || return 0; timeout 60 aws s3 rm "s3://$b/spot-join/$1/" --recursive --only-show-errors --region "$JOIN_REGION" >/dev/null 2>&1 || true; }
die() { local rc=$1; shift; printf '%s\n' "$*" >&2; jq -nc --arg e "$*" '{error:$e}'; exit "$rc"; }
# GCP-KEYLESS-AUTOMATION-AUTH: the actor SA by Workload Identity Federation (no human session · src/fleet/gcp-keyless-auth.ts) when this
# host has the WIF config — the impersonation flag is then dropped (the config already IS the SA) · no config = the old path ·
# configured but a credential missing = «측정 불가» (exit 1), never a quiet empty answer. ELANOUS_GCP_KEYLESS_ENV = a fake in sims.
GCP_AUTH_MODE=; GCP_KEEP_ON_LABELS=
keyless_helper() { if [[ -n ${ELANOUS_GCP_KEYLESS_ENV:-} ]]; then "$ELANOUS_GCP_KEYLESS_ENV" "$@"; else bun "$HERE/../lib/gcp-keyless-env.ts" "$@"; fi; }
# fail closed: a helper that did not run (bun missing · crash) or printed no mode = refused, never the human session
gcp_keyless_init() {
  local out
  out=$(keyless_helper --role actor 2>/dev/null) || die 1 "GCP 측정 불가 (keyless auth helper failed)"
  eval "$out"
  case ${GCP_AUTH_MODE:-} in
    wif) gsa= ;;
    legacy) ;;
    unmeasurable) die 1 "GCP 측정 불가 (keyless auth): ${GCP_AUTH_REASON:-unknown}" ;;
    *) die 1 "GCP 측정 불가 (keyless auth mode empty)" ;;
  esac
  [[ -n $GCP_KEEP_ON_LABELS ]] || die 1 "GCP keep-on label keys unknown"
}
[[ $prov == gcp && $step != price ]] && gcp_keyless_init
gc() { gcloud "$@" --project "$gproj" ${gsa:+--impersonate-service-account=$gsa} --quiet 2>&1; }
# a JSON read: stderr (the impersonation WARNING) must not land in the answer jq parses
gcj() { gcloud "$@" --project "$gproj" ${gsa:+--impersonate-service-account=$gsa} --quiet 2>/dev/null; }
# Distinguish capacity stockouts from account quota changes during a batch.
NOSTOCK='InsufficientInstanceCapacity|SpotMaxPriceTooLow|capacity-not-available|InsufficientCapacity|Unsupported.*spot|ZONE_RESOURCE_POOL_EXHAUSTED|does not have enough resources|stockout|STOCKOUT'

QUOTA='MaxSpotInstanceCountExceeded|VcpuLimitExceeded|InstanceLimitExceeded|QUOTA_EXCEEDED|[Qq]uota .*exceeded'
launch_error() {
  [[ $transport == gateway ]] || join_key_drop "$host"
  grep -Eq "$QUOTA" <<<"$1" && die 6 "quota: ${1:0:300}"
  grep -Eq "$NOSTOCK" <<<"$1" && die 4 "no stock: ${1:0:300}"
  die 1 "launch failed: ${1:0:300}"
}

# SPOT-TAILNET-EPHEMERAL-NODES: a retired spot must leave no offline peer. `tailscale logout` drops an ephemeral node at once, but it runs
# detached (it cuts its own ssh) — terminating the VM right after raced it and left an offline record (701 of 717 peers). So: ask the node to
# log out, then wait (≤ 30 s) until HQ no longer sees it online; a node HQ cannot reach, or a status HQ cannot read, is not waited for.
tailnet_drop() {
  timeout 15 ssh -o BatchMode=yes -o ConnectTimeout=6 -o ServerAliveInterval=3 -o ServerAliveCountMax=2 "$host" 'sudo nohup tailscale logout >/dev/null 2>&1 &' >/dev/null 2>&1 || return 0
  local _ st
  for _ in $(seq 1 15); do
    st=$(tailscale status --json 2>/dev/null) || return 0
    jq -e --arg h "$host" '[.Peer[]? | select(.HostName==$h and .Online==true)] | length == 0' <<<"$st" >/dev/null 2>&1 && return 0
    sleep 2
  done
}

# Join and retire can run in parallel. Lock the short SSH config edit, keeping cloud and SSH waits outside.
ssh_alias() {
  python3 - "$SSHCFG" "$host" "${1:-}" "$user" "$KEY" <<'PYALIAS'
import fcntl
import os
import pathlib
import sys
import tempfile

path, host, ip, user, key = sys.argv[1:]
config = pathlib.Path(path)
begin = f"# BEGIN elanous-spot {host}"
end = f"# END elanous-spot {host}"
with open(f"{path}.spot.lock", "a") as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    if not config.exists() and not ip:
        sys.exit(0)
    lines = []
    in_block = False
    for line in config.read_text().splitlines() if config.exists() else []:
        if line == begin:
            in_block = True
        elif line == end:
            in_block = False
        elif not in_block:
            lines.append(line)
    if ip:
        lines[:0] = [
            begin, f"Host {host} {host}.*", f"  HostName {ip}", f"  User {user}",
            f"  IdentityFile {key}", "  IdentitiesOnly yes",
            "  UserKnownHostsFile ~/.ssh/spot-known_hosts",
            "  StrictHostKeyChecking accept-new", end,
        ]
    with tempfile.NamedTemporaryFile(mode="w", dir=config.parent, delete=False) as tmp:
        tmp.write("\n".join(lines) + "\n")
    os.replace(tmp.name, config)
PYALIAS
}

pubip() {
  case $prov in
    aws) aws ec2 describe-instances --region "$region" --filters "Name=tag:elanous-host,Values=$host" "Name=tag:owner,Values=$OWNER" "Name=instance-state-name,Values=pending,running" \
           --query 'Reservations[].Instances[].[InstanceId,PublicIpAddress]' --output text 2>/dev/null | head -1 ;;
    gcp) local n; n=$(gc compute instances describe "elanous-$host" --zone "$zone" --format='value(id,networkInterfaces[0].accessConfigs[0].natIP)' | tail -1); printf '%s\n' "$n" ;;
  esac
}

transport=$(j .transport); transport=${transport:-tailnet}
if [[ $transport == gateway ]]; then
  source "$HERE/spot-gateway.sh" || die 2 "gateway helper missing"
  case $step in
    demand) gateway_admin demand <<<'{}' || die 1 "Gateway demand unavailable"; exit 0 ;;
    join)
      waitS=$(j .gateway.waitS); [[ $waitS =~ ^[1-9][0-9]{0,2}$ ]] || die 2 "invalid gateway wait"
      untilAt=$((SECONDS + waitS))
      while (( SECONDS < untilAt )); do
        status=$(gateway_status) && jq -e '.ready == true' <<<"$status" >/dev/null && { echo "$status"; exit 0; }
        sleep 5
      done
      die 1 "gateway heartbeat missing" ;;
    notice|heartbeat) gateway_status || die 1 "gateway status unavailable"; exit 0 ;;
    launch|terminate|cloud) ;;
    *) die 2 "unsupported gateway operation" ;;
  esac
elif [[ $transport != tailnet ]]; then die 2 "unknown transport"; fi

if [[ $prov == azure ]]; then
  source "$HERE/spot-azure.sh" || die 2 'Azure adapter missing'
  case $step in price|score|quota|cloud|list) az_step "$step"; exit $? ;; esac
fi

case $step in
  price)
    [[ $market == spot ]] || { jq -nc '{usd:null}'; exit 0; }
    if [[ $prov == aws ]]; then
      p=$(timeout 40 aws ec2 describe-spot-price-history --region "$region" --instance-types "$type" --availability-zone "$zone" \
            --product-descriptions Linux/UNIX --start-time "$(date -u +%Y-%m-%dT%H:%M:%S)" --query 'SpotPriceHistory[0].SpotPrice' --output text 2>/dev/null)
      [[ $p =~ ^[0-9.]+$ ]] && jq -nc --argjson u "$p" '{usd:$u}' || jq -nc '{usd:null}'
    elif [[ $prov == gcp || $prov == azure ]]; then
      [[ $prov != gcp ]] || gcp_keyless_init
      [[ $GCP_AUTH_MODE != wif ]] || offer=$(jq 'del(.impersonate)' <<<"$offer")
      bun "$HERE/spot-prices.ts" <<<"$offer"
    else jq -nc '{usd:null}'; fi ;;

  score)
    # the cloud's spot placement score (1–10 · capacity-optimized) for this type in this zone · null = unknown (gcp · API refusal)
    [[ $market == spot && $prov == aws ]] || { jq -nc '{score:null}'; exit 0; }
    zid=$(timeout 30 aws ec2 describe-availability-zones --region "$region" --zone-names "$zone" --query 'AvailabilityZones[0].ZoneId' --output text 2>/dev/null)
    s=$(timeout 40 aws ec2 get-spot-placement-scores --region "$region" --instance-types "$type" --target-capacity 1 --single-availability-zone \
          --region-names "$region" --query "SpotPlacementScores[?AvailabilityZoneId=='$zid'].Score | [0]" --output text 2>/dev/null)
    [[ $s =~ ^[0-9]+$ ]] && jq -nc --argjson s "$s" '{score:$s}' || jq -nc '{score:null}' ;;

  quota)
    case $prov in
      aws)
        # AWS EC2 quotas are measured in default vCPUs, shared across standard families in a region.
        [[ $type =~ ^[acdhimrtz][0-9] ]] || die 2 "unsupported AWS quota family: $type"
        if [[ $market == spot ]]; then
          pool=L-34B43A08
          active=$(timeout 30 aws ec2 describe-spot-instance-requests --region "$region" \
            --filters Name=state,Values=open,active --query 'SpotInstanceRequests[].LaunchSpecification.InstanceType' --output json) || die 1 "AWS Spot usage unavailable"
        else
          pool=L-1216C47A
          active=$(timeout 30 aws ec2 describe-instances --region "$region" \
            --filters Name=instance-state-name,Values=pending,running \
            --query 'Reservations[].Instances[?InstanceLifecycle==null].InstanceType[]' --output json) || die 1 "AWS On-Demand usage unavailable"
        fi
        limit=$(timeout 30 aws service-quotas get-service-quota --region "$region" --service-code ec2 --quota-code "$pool" \
          --query Quota.Value --output json) || die 1 "AWS applied vCPU quota unavailable"
        active=$(jq -ce 'if type == "array" then map(select(test("^[acdhimrtz][0-9]"))) else error("invalid usage") end' <<<"$active") || die 1 "AWS usage unreadable"
        kinds=$(jq -r --arg type "$type" '. + [$type] | unique[]' <<<"$active")
        cpus=$(timeout 30 aws ec2 describe-instance-types --region "$region" --instance-types $kinds \
          --query 'InstanceTypes[].[InstanceType,VCpuInfo.DefaultVCpus]' --output json) || die 1 "AWS vCPU counts unavailable"
        jq -cen --arg pool "aws/$region/$pool" --arg type "$type" --argjson limit "$limit" --argjson active "$active" --argjson cpus "$cpus" '
          ($cpus | map({key: .[0], value: .[1]}) | from_entries) as $sizes |
          {pool: $pool, units: $sizes[$type], available: ([$limit - ([$active[] | $sizes[.] // error("missing vCPU count")] | add // 0), 0] | max)} |
          select(($limit | type) == "number" and (.units // 0) > 0)' || die 1 "AWS quota unreadable" ;;
      gcp)
        family=$(printf "%s" "${type%%-*}" | tr "[:lower:]" "[:upper:]"); units=${type##*-}
        [[ $units =~ ^[1-9][0-9]*$ ]] || die 2 "unsupported GCP machine type: $type"
        quotas=$(gcj compute regions describe "$region" --format='json(quotas)') || die 1 "GCP regional quota unavailable"
        jq -ce --arg region "$region" --arg family "${family}_CPUS" --arg market "$market" --argjson units "$units" '
          (.quotas | map(select(.metric == $family or (.metric == "PREEMPTIBLE_CPUS" and .limit > 0 and $market == "spot")))) as $pools |
          ($pools | map(select(.metric == "PREEMPTIBLE_CPUS")) | first // $pools[0]) |
          select((.limit | type) == "number" and (.usage | type) == "number") |
          {pool: ("gcp/" + $region + "/" + .metric), units: $units, available: ([.limit - .usage, 0] | max)}' <<<"$quotas" || die 1 "GCP CPU quota unreadable" ;;
      *) die 2 "provider $prov does not support quota lookup" ;;
    esac ;;

  launch)
    fixed_name || [[ $market == spot && $host =~ ^spot-[a-z0-9-]{3,40}$ ]] || die 2 "Invalid host or market for launch: $host"
    boot=$(mktemp) || die 1 "bootstrap unavailable"; trap 'rm -f "$boot"' EXIT
    source "$HERE/spot-egress.sh" || die 2 "Missing spot firewall"
    group=$(j .securityGroup); keyArgs=(); metadata=HttpTokens=required,HttpEndpoint=enabled
    [[ $market != spot ]] || metadata+=,HttpPutResponseHopLimit=1
    if [[ $transport == gateway ]]; then
      gateway_boot
    else
    keyArgs=(--key-name "$(j .keyName)")
    # SPOT-JOIN-HQ-KEY: no HQ key pair here = the worker can never be reached after it joins — refuse before any money is spent
    [[ -r $KEY && -r $KEY.pub ]] || die 2 "HQ ssh key $KEY (or .pub) missing on $(hostname -s) — fix providers.ssh_key"
    # The boot script joins the tailnet by itself (no inbound ssh from HQ's public IP: security groups admit a fixed home IP only and
    # HQ moves — the tailnet is the federation's only address). The auth key is NEVER in user-data/metadata (Terra #42562 must-fix 1):
    # it goes from eln secret over stdin to one private S3 object (public access blocked · SSE), the boot script fetches it once by a
    # presigned URL that dies in 15 min, and join/terminate delete the object — the instance metadata holds only a dead URL.

    bucket=$(j .joinBucket); [[ -n $bucket ]] || die 2 "no joinBucket given"
    obj="s3://$bucket/spot-join/$host/$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n').key"
    secret=$(j .joinKeySecret); tag=$(j .tailnetTag)
    [[ $secret =~ ^[A-Z_][A-Z0-9_]*$ && $tag =~ ^tag:[a-z][a-z0-9-]*$ ]] || die 2 "invalid spot tailnet identity"
    # Match the vault's single quoted export. Never eval it or fall back to an inherited value.
    ( line=$(eln secret env --names "$secret" 2>/dev/null) || exit 9
      pattern="^export $secret='([A-Za-z0-9_-]+)'$"
      [[ $line =~ $pattern ]] || exit 9
      printf '%s' "${BASH_REMATCH[1]}" | timeout 60 aws s3 cp - "$obj" --sse AES256 --only-show-errors --region "$JOIN_REGION" ) \
      || { (( $? == 9 )) && die 1 "$secret missing in eln secret"; die 1 "join key upload failed"; }
    url=$(timeout 30 aws s3 presign "$obj" --expires-in 900 --region "$JOIN_REGION" 2>/dev/null) || { join_key_drop "$host"; die 1 "presign failed"; }
    keys=$(cat "$KEY.pub"; for w in $(j '.meshPeers | join(" ")'); do timeout 15 ssh -o BatchMode=yes -o ConnectTimeout=8 "$w" 'cat ~/.ssh/id_ed25519.pub' 2>/dev/null; done)
    {
      printf '#!/bin/bash\n# elanous guardian spot bootstrap (%s) — hostname · HQ ⊕ worker-mesh keys · a fresh tailnet identity\n' "$host"
      printf 'U=%q; HN=%q\n' "$user" "$host"
      printf 'hostnamectl set-hostname "$HN"\nHD=$(getent passwd "$U" | cut -d: -f6)\ninstall -d -m 700 -o "$U" -g "$U" "$HD/.ssh" "$HD/.elanous" "$HD/.elanous/spot"\n'
      printf 'touch "$HD/.ssh/authorized_keys"\n'
      while read -r k; do [[ -n $k ]] && printf 'grep -qxF %q "$HD/.ssh/authorized_keys" || echo %q >> "$HD/.ssh/authorized_keys"\n' "$k" "$k"; done <<<"$keys"
      printf 'chown "$U:$U" "$HD/.ssh/authorized_keys"; chmod 600 "$HD/.ssh/authorized_keys"\n'
      # SPOT-APT-PACKAGES: tools the gates call that the golden image may lack (policy providers.apt_packages · package names only)
      pk=$(j '.aptPackages // [] | map(select(test("^[a-z0-9][a-z0-9.+-]*$"))) | join(" ")')
      # SPOT-BOOT-NO-APT-WAIT: this is the only chance to install. The spot firewall below closes port 80, where Ubuntu's packages are.
      if [[ $market == spot ]]; then
        cat <<'UPGRADE_BOOT'
# BEGIN spot-upgrade
# Ubuntu starts its daily upgrade at a random moment in the first hour and holds the package lock for minutes (12-22: a spot lost for it).
# Ask a running one to stop after its current package, as Ubuntu's own shutdown does. Never kill it.
systemctl mask --now apt-daily.timer apt-daily-upgrade.timer
for i in $(seq 1 36); do
  busy=; for unit in apt-daily apt-daily-upgrade; do [ "$(systemctl show -p ActiveState --value $unit.service)" != activating ] || busy=$unit; done
  [ -n "$busy" ] || break
  [ ! -s /run/unattended-upgrades.pid ] || kill -TERM "$(cat /run/unattended-upgrades.pid)" 2>/dev/null
  sleep 5
done
# END spot-upgrade
UPGRADE_BOOT
      fi
      if [[ -n $pk ]]; then
        printf 'PK=%q\n' "$pk"
        # A missing package is written down here. The catch-up step reads it and fails by name: a later install cannot reach the server.
        cat <<'PACKAGE_BOOT'
if command -v apt-get >/dev/null; then
  apt-get update -qq || true
  why=$(DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 -o Acquire::Retries=3 install -y -qq $PK 2>&1 >/dev/null) || true
  gone=; for p in $PK; do dpkg -s "$p" >/dev/null 2>&1 || gone="$gone $p"; done
  [ -z "$gone" ] || { echo "spot-packages missing:$gone · $(printf %s "$why" | grep -m1 '^E: ')" | tee "$HD/.elanous/spot/packages-missing"; }
fi
PACKAGE_BOOT
      fi
      # SPOT-IMAGE-NO-NODE: install only the verified binary. A failed boot cannot join or take a gate.
      printf '# BEGIN spot-node\nNODE=%q\ncase $(uname -m) in\n' "$(j .node.target)"
      for arch in x64 arm64; do
        machine=x86_64; [[ $arch == arm64 ]] && machine='aarch64|arm64'
        printf '  %s) ARCH=%q; NV=%q; URL=%q; SUM=%q ;;\n' "$machine" "$arch" \
          "$(j ".node.architectures.$arch.version")" "$(j ".node.architectures.$arch.url")" "$(j ".node.architectures.$arch.sha256")"
      done
      printf '  *) echo "spot-node unsupported architecture" >&2; exit 1 ;;\nesac\n'
      cat <<'NODE_BOOT'
[[ -n $NV && -n $URL && $SUM =~ ^[a-f0-9]{64}$ ]] || { echo 'spot-node missing policy pin' >&2; exit 1; }
# node-gyp fetches the headers from nodejs.org, which the spot firewall closes: they come with the binary, from the same verified archive.
INC=${NODE%/bin/node}/include/node
if [[ $("$NODE" --version 2>/dev/null) != "$NV" || $("$NODE" -p process.arch 2>/dev/null) != "$ARCH" || $(cat "$INC/.version" 2>/dev/null) != "$NV" ]]; then
  echo "spot-node install $NV linux-$ARCH"
  (
    set -e
    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    curl -fsSL --retry 4 --retry-all-errors "$URL" > "$work/node.tar.xz"
    echo "$SUM  $work/node.tar.xz" | sha256sum -c -
    tar -xJf "$work/node.tar.xz" -C "$work" --strip-components=1 "node-$NV-linux-$ARCH/bin/node" "node-$NV-linux-$ARCH/include/node"
    [[ $("$work/bin/node" --version) == "$NV" && $("$work/bin/node" -p process.arch) == "$ARCH" ]]
    install -m 755 "$work/bin/node" "$NODE"
    mkdir -p "${INC%/node}"; rm -rf "$INC"; cp -r "$work/include/node" "$INC"; echo "$NV" > "$INC/.version"
  )
  if (( $? != 0 )); then echo 'spot-node install failed' >&2; exit 1; fi
else
  echo "spot-node reuse $NV linux-$ARCH"
fi
grep -q ^npm_config_nodedir= "${ENVF:=/etc/environment}" 2>/dev/null || echo "npm_config_nodedir=${INC%/include/node}" >> "$ENVF"
# END spot-node
NODE_BOOT
      # SPOT-SIM-USERNS (12-07 P0 · judge queue 21): Ubuntu 24.04 blocks unprivileged user namespaces (AppArmor) — the sim world's
      # network-zero sandbox (unshare -rn / bwrap --unshare-net · src/ux-sim/world.ts) then refuses and every sim-scene / E4 run on a
      # Linux worker reads infra-error (no measurement · the judge cannot sign). A throwaway test worker allows them.
      printf 'sysctl -qw kernel.apparmor_restrict_unprivileged_userns=0 2>/dev/null; [ -e /proc/sys/kernel/apparmor_restrict_unprivileged_userns ] && echo kernel.apparmor_restrict_unprivileged_userns=0 > /etc/sysctl.d/60-elanous-sim-userns.conf\n'
      if [[ $prov == azure ]]; then
        tsInstall=$(j .azure.tailscaleInstallUrl)
        [[ $tsInstall == https://* ]] || die 2 'Azure tailnet bootstrap policy missing'
        printf 'if ! command -v tailscale >/dev/null; then t=$(mktemp) || exit 1; curl -fsSL %q -o "$t" && sh "$t"; rc=$?; rm -f "$t"; [ "$rc" = 0 ] || exit 1; fi\n' "$tsInstall"
      fi
      printf 'systemctl stop tailscaled; rm -f /var/lib/tailscale/tailscaled.state; systemctl start tailscaled\n'
      printf 'umask 077; for i in $(seq 1 20); do curl -fsS --max-time 20 %q -o /root/.ts.key && break; sleep 6; done\n' "$url"
      if [[ $market == spot ]]; then
        printf 'command -v nft >/dev/null || apt-get -o DPkg::Lock::Timeout=120 install -y -qq nftables || { echo "spot-egress: nft missing"; exit 1; }\n'
        spot_egress
        printf 'mkdir -p /etc/systemd/system/tailscaled.service.d\nprintf "[Unit]\\nRequires=spot-egress.service\\nAfter=spot-egress.service\\n" >/etc/systemd/system/tailscaled.service.d/egress.conf\n'
      fi
      printf 'for i in 1 2 3 4 5; do tailscale up --reset --auth-key=file:/root/.ts.key --hostname="$HN" --advertise-tags=%s && break; sleep 10; done\nrm -f /root/.ts.key\n' "$tag"
    } > "$boot"
    fi
    case $prov in
      aws)
        # SPOT-ACTUATOR-ONDEMAND-BASH32 (12-21 aws4 lifecycle live run): an on-demand offer leaves mo=() and macOS bash 3.2 under
        # `set -u` reads "${mo[@]}" as unbound → every on-demand launch died with «launch failed:» before run-instances. Expand only
        # when set. Optional offer disks (rootGb · dataGb) map to gp3 volumes deleted with the instance (fixed VMs: 100 G + 300 G).
        if [[ $(j .transport) == gateway ]]; then
          bash "$HERE/../dr/spot-gateway-image.sh" audit "$boot" >/dev/null || die 1 "Gateway user-data failed the secret audit"
        fi
        bd=(); rg=$(j .rootGb); dg=$(j .dataGb)
        [[ -z $rg || $rg =~ ^[1-9][0-9]{0,4}$ ]] && [[ -z $dg || $dg =~ ^[1-9][0-9]{0,4}$ ]] || die 2 "invalid offer disk size"
        if [[ -n $rg || -n $dg ]]; then
          bd=(--block-device-mappings "$(jq -nc --arg r "$rg" --arg d "$dg" '[($r | select(. != "") | {DeviceName:"/dev/sda1",Ebs:{VolumeSize:tonumber,VolumeType:"gp3",DeleteOnTermination:true}}),
            ($d | select(. != "") | {DeviceName:"/dev/sdf",Ebs:{VolumeSize:tonumber,VolumeType:"gp3",DeleteOnTermination:true}})]')")
        fi
        mo=(); [[ $market == spot ]] && mo=(--instance-market-options "$(jq -nc --arg p "$(j .maxPriceUsd)" '{MarketType:"spot",SpotOptions:({SpotInstanceType:"one-time",InstanceInterruptionBehavior:"terminate"} + (if $p=="" then {} else {MaxPrice:$p} end))}')")
        tags="ResourceType=instance,Tags=[{Key=Name,Value=elanous-$host},{Key=owner,Value=$OWNER},{Key=elanous-host,Value=$host},{Key=market,Value=$market}]"
        vtags="ResourceType=volume,Tags=[{Key=Name,Value=elanous-$host},{Key=owner,Value=$OWNER},{Key=elanous-host,Value=$host}]"
        # the newest worker golden image of the family (RES golden-daily writes golden-aws-MMDD daily)
        image=$(timeout 40 aws ec2 describe-images --region "$region" --owners self --filters "Name=name,Values=$family-*" Name=state,Values=available \
                --query 'sort_by(Images,&CreationDate)[-1].ImageId' --output text 2>/dev/null)
        [[ $image == ami-* ]] || die 1 "no available image of family $family"
        out=$(timeout 90 aws ec2 run-instances --region "$region" --client-token "$host" --image-id "$image" --instance-type "$type" ${keyArgs[@]+"${keyArgs[@]}"} \
              --subnet-id "$(j .subnet)" --security-group-ids "$group" --associate-public-ip-address \
              --metadata-options "$metadata" ${bd[@]+"${bd[@]}"} ${mo[@]+"${mo[@]}"} --tag-specifications "$tags" "$vtags" \
              --user-data "file://$boot" --query 'Instances[0].InstanceId' --output text 2>&1); rc=$?
        if (( rc != 0 )); then launch_error "$out"; fi
        iid=$out
        if [[ $transport == gateway ]]; then gateway_expect; fi
        timeout 300 aws ec2 wait instance-running --region "$region" --instance-ids "$iid" 2>/dev/null || die 1 "instance $iid not running in 300 s"
        ip=$(aws ec2 describe-instances --region "$region" --instance-ids "$iid" --query 'Reservations[0].Instances[0].PublicIpAddress' --output text 2>/dev/null)
        jq -nc --arg i "$iid" --arg ip "$ip" --arg z "$zone" --arg t "$type" --arg m "$market" --arg im "$image" --arg rl "${RELAYS:-none}" '{instanceId:$i,publicIp:$ip,zone:$z,type:$t,market:$m,image:$im,relays:$rl}' ;;
      gcp)
        pm=(); [[ $market == spot ]] && pm=(--provisioning-model=SPOT --instance-termination-action=DELETE)
        out=$(timeout 300 gcloud compute instances create "elanous-$host" --zone "$zone" --machine-type "$type" --image-family "$family" --image-project "$gproj" \
              --boot-disk-size "$(j .diskGb)GB" --boot-disk-type pd-balanced "${pm[@]}" \
              --labels "owner=$OWNER,elanous-host=$host,market=$market" --metadata-from-file "startup-script=$boot" \
              --project "$gproj" ${gsa:+--impersonate-service-account=$gsa} --quiet --format='value(id,networkInterfaces[0].accessConfigs[0].natIP)' 2>&1); rc=$?
        if (( rc != 0 )); then launch_error "$out"; fi
        ip=$(tail -1 <<<"$out" | awk '{print $2}')
        jq -nc --arg i "elanous-$host" --arg ip "$ip" --arg z "$zone" --arg t "$type" --arg m "$market" --arg rl "${RELAYS:-none}" '{instanceId:$i,publicIp:$ip,zone:$z,type:$t,market:$m,relays:$rl}' ;;
      azure) az_step launch ;;
      *) die 2 "provider $prov not supported for spot" ;;
    esac ;;

  join)
    # wait for the boot script's tailnet node (≤ 8 min), then speak only the tailnet
    tip=''; for _ in $(seq 1 48); do
      tip=$(tailscale status --json 2>/dev/null | jq -r --arg h "$host" '[.Peer[]? | select(.HostName==$h and .Online==true) | .TailscaleIPs[0]] | first // empty')
      [[ -n $tip ]] && break; sleep 10; done
    join_key_drop "$host"   # used or not, the key object goes now (the URL is dead in 15 min anyway)
    [[ -n $tip ]] || die 1 "$host never came online on the tailnet (8 min) — boot script / auth key"
    # HQ ssh alias (managed block · removed on terminate) — res-actuator.sh / pregate.py speak `ssh <host>`; the `<host>.*` alias is the
    # tailnet MagicDNS name the static-key lease door dials (SPOT-IMPLEMENT-ROLE · 12-04 live: «ssh rc=255 · host key verification»)
    ssh_alias "$tip" || die 1 "could not write SSH alias for $host"
    ok=0; for _ in $(seq 1 18); do ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" true 2>/dev/null && { ok=1; break; }; sleep 10; done
    (( ok )) || die 1 "tailnet ssh $host failed (3 min)"
    poll=$(j .pollS); repo=$(j .repoDir)
    [[ $poll =~ ^[1-9][0-9]*$ && $repo =~ ^~/[a-zA-Z0-9._/-]+$ ]] || die 2 "invalid watcher policy"
    scp -q -o BatchMode=yes "$HERE/spot-notice-watch.sh" "$host:.elanous/spot/spot-notice-watch.sh" || die 1 "watcher copy failed"
    watcherGroup=
    [[ $market != spot ]] || watcherGroup=--gid=spotnotice
    ssh -o BatchMode=yes "$host" "chmod +x ~/.elanous/spot/spot-notice-watch.sh; sudo systemd-run --unit elanous-spot-notice $watcherGroup --property=Restart=always --uid=\$(id -u) \$HOME/.elanous/spot/spot-notice-watch.sh $host $prov live $poll $repo" >/dev/null 2>&1 \
      || ssh -o BatchMode=yes "$host" "nohup ~/.elanous/spot/spot-notice-watch.sh $host $prov live $poll $repo >/dev/null 2>&1 &" || die 1 "watcher start failed"
    pip=$(pubip | awk '{print $2}')
    jq -nc --arg t "$tip" --arg p "${pip:-}" '{tailnetIp:$t,publicIp:$p}' ;;

  version)
    # SPOT-BOOT-NO-APT-WAIT: what the boot could not install stays missing behind the spot firewall. Say so before anything else runs.
    lost=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" 'cat ~/.elanous/spot/packages-missing 2>/dev/null; true') || die 1 "unreachable: $host"
    [[ -z $lost ]] || die 1 "${lost:0:300}"
    # Managed spot and on-demand workers can still boot a previous AMI during rollout.
    if [[ -n $(j .checkoutScript) && -n $(j .gitIdentity.name) ]]; then
      source "$HERE/../dr/golden-worker.sh"
      setup=$(worker_script "$HERE/../dr") || die 1 "official worker tools unavailable"
      ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" 'bash -s' <<<"$setup" >&2 || die 1 "worker setup failed on $host"
    fi
    # spot onboarding «catch-up»: a spot worker boots from the daily worker golden image (RES golden-daily) — the installed eln must run
    # The fleet ledger admits the host to this path while it is still quarantined from worker routing.
    v=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" 'eln --version' 2>/dev/null | tail -1) || die 1 "eln does not run on $host"
    [[ $v =~ [0-9a-f]{40} ]] || die 1 "eln --version unreadable: ${v:0:120}"
    # SPOT-CATCHUP-TO-HQ: with a wanted commit, an older eln is moved to it from the worker's source checkout (no release download)
    want=$(j .wantSha); src=$(j .sourceDir)
    if [[ -n $want && $v != *"$want"* ]]; then
      [[ $want =~ ^[0-9a-f]{40}$ && $src =~ ^[A-Za-z0-9._/-]+$ ]] || die 2 "bad catch-up offer"
      # SPOT-CATCHUP-NO-ACTOR (12-14 01:5x live: every catch-up was refused «rail ledger refused: no actor (rail-actor-missing)» — the
      # worker's non-interactive ssh shell has no ELANOUS_ACTOR/TRACK/SEAT, so a spot whose golden eln ≠ the HQ commit never onboarded and
      # the failed-launch backoff then blocked scale-up). Name the caller as update-all does (#41055): ELANOUS_ACTOR → ELANOUS_TRACK →
      # guardian-spot (this graph) · an unshaped value falls through. The refusal tail now reaches the onboarding reason (was hidden).
      actor=guardian-spot
      for a in "${ELANOUS_ACTOR:-}" "${ELANOUS_TRACK:-}"; do [[ $a =~ ^[A-Za-z0-9._:@-]{1,64}$ ]] && { actor=$a; break; }; done
      cu=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "cd ~/$src && git fetch -q origin main && git checkout -q --detach $want && bun install --frozen-lockfile && { ELANOUS_INSTALL_INTERACTIVE=1 ELANOUS_INSTALL_ANSWER=y ELANOUS_INSTALL_SETUP_EXEC=/usr/bin/true ELANOUS_ACTOR=$actor eln self-update --from ~/$src --dev >/tmp/elanous-spot-catchup.log 2>&1 || { tail -n 3 /tmp/elanous-spot-catchup.log; exit 1; }; }" 2>&1) \
        || die 1 "catch-up to ${want:0:12} failed on $host: $(tail -n 3 <<<"$cu" | tr '\n' ' ' | cut -c1-300)"
      v=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" 'eln --version' 2>/dev/null | tail -1)
      [[ $v == *"$want"* ]] || die 1 "catch-up left eln at ${v:0:80} (want ${want:0:12})"
    fi
    # A fresh spot may have no checkout for the native package loop yet.
    checkout=$(j '.checkoutScript // .checkout')
    if [[ -n $checkout ]]; then
      ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "$checkout" || die 1 "fleet checkout failed on $host"
    fi
    # RESOURCE-READINESS-CONTRACT git_identity: a worker with no commit identity gets the policy one (only when empty · never replaced)
    gn=$(j '.gitIdentity.name // empty'); ge=$(j '.gitIdentity.email // empty')
    if [[ -n $gn && -n $ge ]]; then
      [[ $gn =~ ^[A-Za-z0-9][A-Za-z0-9\ ._-]*$ && $ge =~ ^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$ ]] || die 2 "bad git identity in policy"
      ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "[ -n \"\$(git config --global user.name)\" ] || git config --global user.name '$gn'; [ -n \"\$(git config --global user.email)\" ] || git config --global user.email '$ge'" \
        || die 1 "git identity could not be set on $host"
    fi
    # SPOT-APT-PACKAGES: a worker without the gate tools is not caught up (rg missing = every .rules disproof fails · zsh missing = every
    # zsh-script test reads FileNotFoundError). SPOT-GATE-TOOLS-ZSH: a fresh Ubuntu boot runs unattended-upgrades holding the dpkg lock
    # (12-14: one of 7 spots refused «packages missing» for it) — apt waits for the lock instead of failing the onboarding.
    pk=$(j '.aptPackages // [] | map(select(test("^[a-z0-9][a-z0-9.+-]*$"))) | join(" ")')
    if [[ -n $pk ]]; then
      ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "dpkg -s $pk >/dev/null 2>&1 || { sudo -n apt-get update -qq >/dev/null 2>&1; sudo -n DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 install -y -qq $pk >/dev/null 2>&1; dpkg -s $pk >/dev/null 2>&1; }" \
        || die 1 "packages missing on $host: $pk"
    fi
    # Even a current image needs the optional modules in each checkout the readiness probe can select.
    native=$(j '(.nativePackages // []) | @sh') || die 2 "invalid native packages"
    if [[ -n $native ]]; then
      dirs=$(j '(.repoPaths // []) | @sh') || die 2 "invalid readiness paths"
      [[ -n $dirs && $dirs != *..* ]] || die 2 "invalid readiness paths for $native"
      ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "
        found=false
        for path in $dirs; do
          dir=\"\$HOME/\$path\"
          [ -e \"\$dir/.git\" ] || continue
          found=true
          (cd \"\$dir\" && bun install --frozen-lockfile >/dev/null &&
            bun add --no-save --trust $native >/dev/null &&
            node -e 'for (const p of process.argv.slice(1)) require(p.replace(/@[^@]+$/, \"\"))' $native &&
            changes=\$(git status --porcelain -- package.json bun.lock bun.lockb) && [ -z \"\$changes\" ]) || exit 1
        done
        \$found" || die 1 "native install failed on $host: $native"
    fi
    # SPOT-SIM-USERNS: a worker joined before the boot line (or an image that resets it) is fixed here — the sim sandbox probe must pass
    ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" 'unshare -rn true 2>/dev/null || { sudo -n sysctl -qw kernel.apparmor_restrict_unprivileged_userns=0 && echo kernel.apparmor_restrict_unprivileged_userns=0 | sudo -n tee /etc/sysctl.d/60-elanous-sim-userns.conf >/dev/null; unshare -rn true; }' \
      || die 1 "sim network sandbox (unshare -rn) unusable on $host — sim-scene / E4 runs would all read infra-error"
    # SPOT-GATE-MIRROR (12-08 01:1x): every remote pregate pushes its commits to the gate mirror (gate-remote · `gateRemote.mirror`) —
    # a worker without it fails each pregate before any test with «push-failed rc=128 · make sure you have the correct access rights».
    # node-setup creates it on fleet hosts; a disposable worker gets it here (bare · HEAD=main · objects untouched when present).
    gm=$(j '.gateMirror // empty')
    if [[ -n $gm ]]; then
      [[ $gm =~ ^(~/|/)[A-Za-z0-9._/-]+$ && $gm != *..* ]] || die 2 "bad gate mirror path: $gm"
      target="$host:${gm#\~/}"
      [[ $gm == "~/"* ]] && gm="\$HOME/${gm#\~/}"
      # The disk check measures the work folder. On a new spot nobody has made it yet, so gate and test read «data_disk failed» and the desk
      # gives the spot no work at all (12-22: ready 7 to 170 min with none).
      wd=$(j '.workDir // empty')
      if [[ -n $wd ]]; then
        [[ $wd =~ ^(~/|/)[A-Za-z0-9._/-]+$ && $wd != *..* ]] || die 2 "bad work folder path: $wd"
        [[ $wd == "~/"* ]] && wd="\$HOME/${wd#\~/}"
        ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "mkdir -p \"$wd\"" || die 1 "work folder could not be made on $host"
      fi
      # an existing path must already be a bare repository — checked before anything is written; then HEAD=main (as node-setup
      # linux_mirror) · objects and refs are never touched
      ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "m=$gm; if [ -e \"\$m\" ]; then [ \"\$(git --git-dir=\"\$m\" rev-parse --is-bare-repository 2>/dev/null)\" = true ] && git --git-dir=\"\$m\" symbolic-ref HEAD refs/heads/main; else mkdir -p \"\$(dirname \"\$m\")\" && git init -q --bare -b main \"\$m\"; fi" \
        || die 1 "gate mirror $gm could not be prepared on $host — remote pregate would fail at push"
      # SPOT-GATE-MIRROR-SEED (12-08 17:3x live: 7 new workers · the first pregate on each «push-failed … unexpected disconnect» —
      # an EMPTY bare mirror makes the HQ push the whole history in one pack): a mirror without main is seeded once from the worker's own
      # golden checkout (main only) so every push is incremental. A mirror that already has main is never touched.
      repo=$(j '.repoDir')
      if [[ -n $repo ]]; then
        ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "m=$gm; r=$repo; git --git-dir=\"\$m\" rev-parse -q --verify 'refs/heads/main^{commit}' >/dev/null && exit 0; ref=\$(git -C \"\$r\" for-each-ref --format='%(refname)' refs/remotes/origin/main refs/heads/main | head -1); [ -n \"\$ref\" ] && timeout 300 git --git-dir=\"\$m\" fetch -q \"\$r\" \"+\$ref:refs/heads/main\"" \
          || die 1 "gate mirror $gm could not be seeded from $repo on $host — the first push would carry the whole history"
      fi
      # Exercise the same HQ → SSH receive-pack path as gate-remote, independent of the guardian cwd.
      if [[ $(j .verifyPush) == true ]]; then
        (
          unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
          scratch=$(mktemp -d) || exit 1
          trap 'rm -rf -- "$scratch"' EXIT
          git init --bare -q "$scratch" || exit 1
          ref=refs/elanous/readiness/$(basename "$scratch")
          bundle="$scratch/probe.bundle"
          # A tiny synthetic commit proves bundle transfer without copying repository history.
          tree=$(git -C "$scratch" mktree </dev/null) &&
            commit=$(git -C "$scratch" -c user.name="$gn" -c user.email="$ge" commit-tree "$tree" -m readiness) &&
            git -C "$scratch" update-ref "$ref" "$commit" &&
            git -C "$scratch" bundle create "$bundle" "$ref" &&
            git -C "$scratch" bundle verify "$bundle" >/dev/null 2>&1 || exit 1
          remote=$(ssh -o BatchMode=yes "$host" 'mktemp') || exit 1
          [[ $remote =~ ^/[A-Za-z0-9._/-]+$ ]] || exit 1
          trap 'ssh -o BatchMode=yes "$host" "rm -f -- $remote"; rm -rf -- "$scratch"' EXIT
          scp -q -o BatchMode=yes "$bundle" "$host:$remote" &&
            ssh -o BatchMode=yes "$host" "git --git-dir=$gm bundle verify $remote" >/dev/null 2>&1 || exit 1
          oid=$(git -C "$scratch" hash-object -w --stdin <<<"$ref") || exit 1
          git -C "$scratch" push -q "$target" "$oid:$ref" || exit 1
          seen=$(git -C "$scratch" ls-remote --exit-code "$target" "$ref") || seen=
          git -C "$scratch" push -q "$target" ":$ref" && [[ $seen == "$oid"$'\t'"$ref" ]]
        ) || die 1 "gate mirror push verification failed on $host"
      fi
    fi
    jq -nc --arg v "$v" '{eln:$v}' ;;

  auth)
    # the credential a test/gate worker needs: the repository remote answers (the golden image carries the worker git credential)
    repo=$(j '.repoDir'); [[ -n $repo ]] || die 2 "no repoDir given"
    ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "cd $repo && timeout 60 git ls-remote --exit-code origin refs/heads/main >/dev/null" \
      || die 1 "repo remote unreachable from $host"
    jq -nc '{repo:"ok"}' ;;

  smoke|task)
    # ONE real task on the worker: a fresh worktree of origin/main ⊕ bun install (cache) ⊕ the focused test(s) of the offer JSON
    tests=$(j '.tests | join(" ")'); [[ -n $tests ]] || die 2 "no tests given"
    repo=$(j '.repoDir'); [[ -n $repo ]] || die 2 "no repoDir given"
    # phase clocks = policy onboard.task_budget_s (the caller waits their sum ⊕ margin) — no budget, no run
    t_fetch=$(j .budget.fetchS); t_install=$(j .budget.installS); t_test=$(j .budget.testS)
    [[ $t_fetch =~ ^[0-9]+$ && $t_install =~ ^[0-9]+$ && $t_test =~ ^[0-9]+$ ]] || die 2 "no task budget given (policy onboard.task_budget_s)"
    if [[ $step == smoke && $market == spot ]]; then
      ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "timeout 10 bash ~/.elanous/spot/spot-notice-watch.sh $host $prov locate" >&2 \
        || die 1 "reclaim notifier missing on $host"
    fi
    id=$(date +%s)-$RANDOM
    out=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "bash -s" 2>&1 <<EOS
set -e; cd $repo; timeout $t_fetch git fetch -q origin main
w=/tmp/elanous-spot-$step-$id; git worktree add -q --detach \$w FETCH_HEAD
trap 'cd $repo; git worktree remove --force \$w' EXIT
cd \$w
s=\$(date +%s); timeout $t_install bun install --frozen-lockfile
set +e; timeout $t_test bun test $tests > /tmp/elanous-spot-$id.log 2>&1; rc=\$?; tail -4 /tmp/elanous-spot-$id.log
sha=\$(git rev-parse HEAD)
echo "SPOT_TASK sha=\$sha secs=\$((\$(date +%s)-s)) rc=\$rc"; exit \$rc
EOS
); rc=$?
    printf '%s\n' "$out" | tail -5 >&2
    (( rc == 0 )) || die 1 "task failed on $host: $(tail -1 <<<"$out")"
    task=$(tail -1 <<<"$out")
    [[ $task =~ ^SPOT_TASK\ sha=[0-9a-f]{40}\ secs=[0-9]+\ rc=0$ ]] || die 1 "task PASS receipt missing on $host"
    jq -nc --arg l "$task" --arg t "$tests" '{task:$l,tests:$t}' ;;

  notice)
    out=$(ssh -o BatchMode=yes -o ConnectTimeout=6 "$host" 'cat ~/.elanous/spot/notice.json 2>/dev/null || echo "{\"notice\":null}"' 2>/dev/null) || die 5 "unreachable"
    tail -1 <<<"$out" ;;

  simulate)
    ssh -o BatchMode=yes -o ConnectTimeout=8 "$host" "~/.elanous/spot/spot-notice-watch.sh $host sim --simulate" | tail -1 ;;

  cloud)
    case $prov in
      aws) out=$(timeout 40 aws ec2 describe-instances --region "$region" --filters "Name=tag:elanous-host,Values=$host" "Name=tag:owner,Values=$OWNER" \
                 --query 'Reservations[].Instances[].[State.Name,StateReason.Code,InstanceLifecycle,SpotInstanceRequestId]' --output text 2>/dev/null) || die 1 "probe failed"
           st=$(awk '$1!="terminated"{print; exit}' <<<"$out"); [[ -n $st ]] || st=$(head -1 <<<"$out")
           [[ -n $st ]] || { jq -nc '{state:"gone",reason:""}'; exit 0; }
           read -r s r lifecycle request <<<"$st"
           # StateReason alone cannot distinguish a price eviction from reclaimed capacity.
           if [[ $s == terminated && $lifecycle == spot && $request == sir-* ]]; then
             code=$(timeout 8 aws ec2 describe-spot-instance-requests --region "$region" --spot-instance-request-ids "$request" \
               --query 'SpotInstanceRequests[0].Status.Code' --output text 2>/dev/null) || code=
             [[ $code == instance-terminated-* ]] && r=$code
           fi
           jq -nc --arg s "$s" --arg r "${r:-}" '{state:$s,reason:$r}' ;;
      gcp) out=$(gc compute instances describe "elanous-$host" --zone "$zone" --format='value(status,lastStopTimestamp)'); rc=$?
           (( rc == 0 )) || { grep -q 'was not found' <<<"$out" && { jq -nc '{state:"gone",reason:""}'; exit 0; }; die 1 "probe failed"; }
           s=$(tail -1 <<<"$out" | awk '{print tolower($1)}'); jq -nc --arg s "$s" '{state:$s,reason:""}' ;;
    esac ;;

  terminate)
    if [[ $transport == gateway ]]; then
      instance=$(j .instanceId)
      [[ $instance =~ ^i-[a-f0-9]{8,17}$ ]] || die 2 "invalid gateway instance"
      gateway_admin revoke "$instance" || die 1 "gateway revocation failed"
    fi
    fixed_name || [[ $host =~ ^spot- ]] || die 3 "refused: $host is not a spot-* host"
    case $prov in
      aws) # a failed describe is NOT «nothing to stop» (Terra #42562 must-fix 2 · an orphan VM is a money leak) → error, the retire retries
           iids=$(timeout 60 aws ec2 describe-instances --region "$region" --filters "Name=tag:elanous-host,Values=$host" "Name=tag:owner,Values=$OWNER" "Name=instance-state-name,Values=pending,running,stopping,stopped" \
                  --query 'Reservations[].Instances[].InstanceId' --output text 2>/dev/null) || die 1 "describe-instances failed for $host — not reporting terminated"
           [[ $iids == None ]] && iids=''
           if [[ -n $iids ]]; then
             [[ $transport == gateway ]] || tailnet_drop   # the node leaves the tailnet BEFORE the VM dies
             timeout 60 aws ec2 terminate-instances --region "$region" --instance-ids $iids >/dev/null 2>&1 || die 1 "terminate failed"
             timeout 300 aws ec2 wait instance-terminated --region "$region" --instance-ids $iids 2>/dev/null || die 1 "$iids not terminated in 300 s — the retire retries"
           fi ;;
      gcp) lab=$(gc compute instances describe "elanous-$host" --zone "$zone" --format='value(labels.owner,labels.elanous-host)'); grc=$?
           if (( grc != 0 )) && [[ $lab != *"was not found"* ]]; then die 1 "describe failed for elanous-$host — not reporting terminated"; fi
           lab=$(tail -1 <<<"$lab")
           if (( grc == 0 )); then
             [[ $lab == "$OWNER"*"$host" ]] || die 3 "refused: elanous-$host labels «$lab» are not owner=$OWNER/$host"
             # keep-on guard (GCP-KEYLESS-AUTOMATION-AUTH E3): the one guard (gcpStopGuard via the helper) · unreadable = refused
             desc=$(gcj compute instances describe "elanous-$host" --zone "$zone" --format=json) || die 3 "refused: keep-on labels unreadable for elanous-$host"
             why=$(keyless_helper --stop-guard <<<"$desc" 2>&1) || die 3 "refused: elanous-$host — ${why:-keep-on guard failed}"
             tailnet_drop
             gc compute instances delete "elanous-$host" --zone "$zone" >/dev/null || die 1 "delete failed"
           fi ;;
      azure) az_step terminate >/dev/null || die 1 "Azure cleanup pending" ;;
      *) die 2 "provider $prov" ;;
    esac
    if [[ $transport != gateway ]]; then
      join_key_drop "$host"
      ssh_alias || die 1 "could not remove SSH alias for $host"
    fi
    jq -nc --arg h "$host" '{terminated:$h}' ;;

  od-stop)
    # an on-demand worker of the approved step-down plan (대표 12-04 07:15 «각 정지 사전 승인 · 삭제 아님»): the keep-on label is the
    # «ask 대표 first» guard and 대표 answered — take it off, then the one stop door (cloud-vm.sh · meter requested/confirmed · PROTECT refused)
    [[ $host =~ ^spot- ]] && die 2 "$host is a spot worker — retire it, not od-stop"
    SSD=$(j .seatState); [[ -n $SSD ]] || die 2 "no seatState given"
    row=$("$SSD/OP/tools/cloud-vm.sh" map 2>/dev/null | awk -F'\t' -v h="$host" '$1==h')
    [[ -n $row ]] || die 3 "$host is not in the host table"
    p=$(cut -f2 <<<"$row"); nm=$(cut -f3 <<<"$row"); lc=$(cut -f4 <<<"$row")
    if [[ $p == aws ]]; then
      iid=$(timeout 60 aws ec2 describe-instances --region "$lc" --filters "Name=tag:Name,Values=$nm" Name=instance-state-name,Values=running --query 'Reservations[0].Instances[0].InstanceId' --output text 2>/dev/null) || die 1 "describe failed for $host"
      [[ $iid == i-* ]] && { timeout 30 aws ec2 delete-tags --region "$lc" --resources "$iid" --tags Key=elanous-keep-on >/dev/null 2>&1 || die 1 "keep-on tag removal failed"; }
    elif [[ $p == gcp ]]; then
      [[ -n $GCP_AUTH_MODE ]] || gcp_keyless_init   # the offer may carry no .provider — the host table says gcp
      timeout 60 gcloud compute instances remove-labels "$nm" --zone "$lc" --project "${gproj:-pearlplaygroud}" ${gsa:+--impersonate-service-account=$gsa} --labels="$GCP_KEEP_ON_LABELS" --quiet >/dev/null 2>&1 || die 1 "keep-on label removal failed"
    else die 2 "provider $p"; fi
    "$SSD/OP/tools/cloud-vm.sh" stop "$host" --apply --reason "$(j .reason)" --source guardian-spot-stepdown >&2 || die 1 "cloud-vm.sh stop $host failed"
    jq -nc --arg h "$host" '{stopped:$h}' ;;

  list)
    case $prov in
      aws) aws ec2 describe-instances --region "$region" --filters "Name=tag:owner,Values=$OWNER" "Name=instance-state-name,Values=pending,running,stopping,stopped" \
             --query 'Reservations[].Instances[].{host:Tags[?Key==`elanous-host`]|[0].Value,instanceId:InstanceId,state:State.Name,type:InstanceType,zone:Placement.AvailabilityZone}' --output json 2>/dev/null \
             | jq -c '{instances:.}' || die 1 "list failed" ;;
      gcp) rows=$(gcj compute instances list --filter "labels.owner=$OWNER" --format=json) || die 1 "list failed"
           [[ -n $rows ]] || die 1 "list failed"
           jq -ec 'if type != "array" then error("invalid instance list") else {instances:[.[]|{host:.labels["elanous-host"],instanceId:.name,state:(.status|ascii_downcase),type:(.machineType|split("/")|last),zone:(.zone|split("/")|last)}]} end' <<<"$rows" || die 1 "list failed" ;;
    esac ;;

  *) die 2 "unknown step $step" ;;
esac
