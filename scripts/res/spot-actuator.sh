#!/usr/bin/env bash
# spot-actuator.sh <step> <host> [json] — the ONE seam through which the guardian spot-worker graphs touch the cloud
# (GUARDIAN-SPOT-WORKERS · src/res-graphs/spot-workers.ts · policy graphs/policies/guardian-spot-workers.yaml).
# Sims and the test universe set ELANOUS_SPOT_ACTUATOR to a fake. Every step prints ONE JSON object on its last stdout line.
#
#   price     <host> <offer-json>  → {"usd":<spot $/h now>|null}  (aws: describe-spot-price-history · gcp: null = the policy cap stands)
#   launch    <host> <offer-json>  → {"instanceId","publicIp","zone","type","market"} · exit 4 = no stock / price (try the next offer)
#                                    Instances carry tag/label owner=guardian-spot ⊕ elanous-host=<host> (the ownership mark).
#                                    The boot script (aws user-data · gcp startup-script) sets the hostname, adds the HQ ⊕ worker-mesh
#                                    public keys (WORKER-HOST-SSH-MESH-20261204) and joins the tailnet with a fresh identity
#                                    (TAILSCALE_AUTHKEY from `eln secret env` → stdin → one private S3 object · the boot script gets a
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
export PATH=$HOME/.bun/bin:$HOME/.local/bin:$HOME/.local/share/elanous/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/snap/bin
step=${1:?step}; host=${2:?host}; offer=${3:-'{}'}
OWNER=guardian-spot
HERE=$(cd "$(dirname "$0")" && pwd)
SSHCFG=$HOME/.ssh/config
j() { jq -r "$1 // empty" <<<"$offer"; }
prov=$(j .provider); zone=$(j .zone); type=$(j .type); market=$(j .market); family=$(j .imageFamily)
region=$(j .region); gproj=$(j .project); gsa=$(j .impersonate); user=$(j .user)
[[ -n $user ]] || user=ubuntu
KEY=$(j .sshKey); KEY=${KEY/#\~/$HOME}; [[ -n $KEY ]] || KEY=$HOME/.ssh/id_ed25519   # the HQ key the workers already trust (policy providers.ssh_key)
JOIN_REGION=$(j .joinRegion); [[ -n $JOIN_REGION ]] || JOIN_REGION=$region
# the one-time tailnet join key object(s) of a host (spot-join/<host>/) — deleted at join, on a failed launch and at terminate
join_key_drop() { local b; b=$(j .joinBucket); [[ -n $b ]] || return 0; timeout 60 aws s3 rm "s3://$b/spot-join/$1/" --recursive --only-show-errors --region "$JOIN_REGION" >/dev/null 2>&1 || true; }
die() { local rc=$1; shift; printf '%s\n' "$*" >&2; jq -nc --arg e "$*" '{error:$e}'; exit "$rc"; }
gc() { gcloud "$@" --project "$gproj" ${gsa:+--impersonate-service-account=$gsa} --quiet 2>&1; }
# no-stock / price signals of each cloud → exit 4 (the graph tries the next offer, then on-demand within budget)
NOSTOCK='InsufficientInstanceCapacity|SpotMaxPriceTooLow|MaxSpotInstanceCountExceeded|capacity-not-available|InsufficientCapacity|Unsupported.*spot|ZONE_RESOURCE_POOL_EXHAUSTED|does not have enough resources|QUOTA_EXCEEDED|stockout|STOCKOUT'

pubip() {
  case $prov in
    aws) aws ec2 describe-instances --region "$region" --filters "Name=tag:elanous-host,Values=$host" "Name=tag:owner,Values=$OWNER" "Name=instance-state-name,Values=pending,running" \
           --query 'Reservations[].Instances[].[InstanceId,PublicIpAddress]' --output text 2>/dev/null | head -1 ;;
    gcp) local n; n=$(gc compute instances describe "elanous-$host" --zone "$zone" --format='value(id,networkInterfaces[0].accessConfigs[0].natIP)' | tail -1); printf '%s\n' "$n" ;;
  esac
}

case $step in
  price)
    [[ $market == spot ]] || { jq -nc '{usd:null}'; exit 0; }
    if [[ $prov == aws ]]; then
      p=$(timeout 40 aws ec2 describe-spot-price-history --region "$region" --instance-types "$type" --availability-zone "$zone" \
            --product-descriptions Linux/UNIX --start-time "$(date -u +%Y-%m-%dT%H:%M:%S)" --query 'SpotPriceHistory[0].SpotPrice' --output text 2>/dev/null)
      [[ $p =~ ^[0-9.]+$ ]] && jq -nc --argjson u "$p" '{usd:$u}' || jq -nc '{usd:null}'
    else jq -nc '{usd:null}'; fi ;;

  score)
    # the cloud's spot placement score (1–10 · capacity-optimized) for this type in this zone · null = unknown (gcp · API refusal)
    [[ $market == spot && $prov == aws ]] || { jq -nc '{score:null}'; exit 0; }
    zid=$(timeout 30 aws ec2 describe-availability-zones --region "$region" --zone-names "$zone" --query 'AvailabilityZones[0].ZoneId' --output text 2>/dev/null)
    s=$(timeout 40 aws ec2 get-spot-placement-scores --region "$region" --instance-types "$type" --target-capacity 1 --single-availability-zone \
          --region-names "$region" --query "SpotPlacementScores[?AvailabilityZoneId=='$zid'].Score | [0]" --output text 2>/dev/null)
    [[ $s =~ ^[0-9]+$ ]] && jq -nc --argjson s "$s" '{score:$s}' || jq -nc '{score:null}' ;;

  launch)
    [[ $host =~ ^spot-[a-z0-9-]{3,40}$ ]] || die 2 "host $host is not a spot-* name"
    # The boot script joins the tailnet by itself (no inbound ssh from HQ's public IP: security groups admit a fixed home IP only and
    # HQ moves — the tailnet is the federation's only address). The auth key is NEVER in user-data/metadata (Terra #42562 must-fix 1):
    # it goes from eln secret over stdin to one private S3 object (public access blocked · SSE), the boot script fetches it once by a
    # presigned URL that dies in 15 min, and join/terminate delete the object — the instance metadata holds only a dead URL.
    boot=$(mktemp); chmod 600 "$boot"; trap 'rm -f "$boot"' EXIT
    bucket=$(j .joinBucket); [[ -n $bucket ]] || die 2 "no joinBucket given"
    obj="s3://$bucket/spot-join/$host/$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n').key"
    ( eval "$(eln secret env --names TAILSCALE_AUTHKEY 2>/dev/null)"; [[ -n ${TAILSCALE_AUTHKEY:-} ]] || exit 9
      printf '%s' "$TAILSCALE_AUTHKEY" | timeout 60 aws s3 cp - "$obj" --sse AES256 --only-show-errors --region "$JOIN_REGION" ) \
      || { (( $? == 9 )) && die 1 "TAILSCALE_AUTHKEY missing in eln secret"; die 1 "join key upload failed"; }
    url=$(timeout 30 aws s3 presign "$obj" --expires-in 900 --region "$JOIN_REGION" 2>/dev/null) || { join_key_drop "$host"; die 1 "presign failed"; }
    keys=$(cat "$KEY.pub"; for w in $(j '.meshPeers | join(" ")'); do timeout 15 ssh -o BatchMode=yes -o ConnectTimeout=8 "$w" 'cat ~/.ssh/id_ed25519.pub' 2>/dev/null; done)
    {
      printf '#!/bin/bash\n# elanous guardian spot bootstrap (%s) — hostname · HQ ⊕ worker-mesh keys · a fresh tailnet identity\n' "$host"
      printf 'U=%q; HN=%q\n' "$user" "$host"
      printf 'hostnamectl set-hostname "$HN"\nHD=$(getent passwd "$U" | cut -d: -f6)\ninstall -d -m 700 -o "$U" -g "$U" "$HD/.ssh" "$HD/.elanous" "$HD/.elanous/spot"\n'
      printf 'touch "$HD/.ssh/authorized_keys"\n'
      while read -r k; do [[ -n $k ]] && printf 'grep -qxF %q "$HD/.ssh/authorized_keys" || echo %q >> "$HD/.ssh/authorized_keys"\n' "$k" "$k"; done <<<"$keys"
      printf 'chown "$U:$U" "$HD/.ssh/authorized_keys"; chmod 600 "$HD/.ssh/authorized_keys"\n'
      printf 'systemctl stop tailscaled; rm -f /var/lib/tailscale/tailscaled.state; systemctl start tailscaled\n'
      printf 'umask 077; for i in $(seq 1 20); do curl -fsS --max-time 20 %q -o /root/.ts.key && break; sleep 6; done\n' "$url"
      printf 'for i in 1 2 3 4 5; do tailscale up --reset --auth-key=file:/root/.ts.key --hostname="$HN" && break; sleep 10; done\nrm -f /root/.ts.key\n'
    } > "$boot"
    case $prov in
      aws)
        mo=(); [[ $market == spot ]] && mo=(--instance-market-options "$(jq -nc --arg p "$(j .maxPriceUsd)" '{MarketType:"spot",SpotOptions:({SpotInstanceType:"one-time",InstanceInterruptionBehavior:"terminate"} + (if $p=="" then {} else {MaxPrice:$p} end))}')")
        tags="ResourceType=instance,Tags=[{Key=Name,Value=elanous-$host},{Key=owner,Value=$OWNER},{Key=elanous-host,Value=$host},{Key=market,Value=$market}]"
        vtags="ResourceType=volume,Tags=[{Key=Name,Value=elanous-$host},{Key=owner,Value=$OWNER},{Key=elanous-host,Value=$host}]"
        # the newest worker golden image of the family (RES golden-daily writes golden-aws-MMDD daily)
        image=$(timeout 40 aws ec2 describe-images --region "$region" --owners self --filters "Name=name,Values=$family-*" Name=state,Values=available \
                --query 'sort_by(Images,&CreationDate)[-1].ImageId' --output text 2>/dev/null)
        [[ $image == ami-* ]] || die 1 "no available image of family $family"
        out=$(timeout 90 aws ec2 run-instances --region "$region" --image-id "$image" --instance-type "$type" --key-name "$(j .keyName)" \
              --subnet-id "$(j .subnet)" --security-group-ids "$(j .securityGroup)" --associate-public-ip-address \
              --metadata-options HttpTokens=required,HttpEndpoint=enabled "${mo[@]}" --tag-specifications "$tags" "$vtags" \
              --user-data "file://$boot" --query 'Instances[0].InstanceId' --output text 2>&1); rc=$?
        if (( rc != 0 )); then join_key_drop "$host"; grep -Eq "$NOSTOCK" <<<"$out" && die 4 "no stock: ${out:0:300}"; die 1 "launch failed: ${out:0:300}"; fi
        iid=$out
        timeout 300 aws ec2 wait instance-running --region "$region" --instance-ids "$iid" 2>/dev/null || die 1 "instance $iid not running in 300 s"
        ip=$(aws ec2 describe-instances --region "$region" --instance-ids "$iid" --query 'Reservations[0].Instances[0].PublicIpAddress' --output text 2>/dev/null)
        jq -nc --arg i "$iid" --arg ip "$ip" --arg z "$zone" --arg t "$type" --arg m "$market" --arg im "$image" '{instanceId:$i,publicIp:$ip,zone:$z,type:$t,market:$m,image:$im}' ;;
      gcp)
        pm=(); [[ $market == spot ]] && pm=(--provisioning-model=SPOT --instance-termination-action=DELETE)
        out=$(timeout 300 gcloud compute instances create "elanous-$host" --zone "$zone" --machine-type "$type" --image-family "$family" --image-project "$gproj" \
              --boot-disk-size "$(j .diskGb)GB" --boot-disk-type pd-balanced "${pm[@]}" \
              --labels "owner=$OWNER,elanous-host=$host,market=$market" --metadata-from-file "startup-script=$boot" \
              --project "$gproj" ${gsa:+--impersonate-service-account=$gsa} --quiet --format='value(id,networkInterfaces[0].accessConfigs[0].natIP)' 2>&1); rc=$?
        if (( rc != 0 )); then join_key_drop "$host"; grep -Eq "$NOSTOCK" <<<"$out" && die 4 "no stock: ${out:0:300}"; die 1 "launch failed: ${out:0:300}"; fi
        ip=$(tail -1 <<<"$out" | awk '{print $2}')
        jq -nc --arg i "elanous-$host" --arg ip "$ip" --arg z "$zone" --arg t "$type" --arg m "$market" '{instanceId:$i,publicIp:$ip,zone:$z,type:$t,market:$m}' ;;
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
    tmp=$(mktemp); [[ -f $SSHCFG ]] && awk -v h="$host" '$0=="# BEGIN elanous-spot " h {s=1} !s {print} $0=="# END elanous-spot " h {s=0}' "$SSHCFG" > "$tmp"
    { printf '# BEGIN elanous-spot %s\nHost %s %s.*\n  HostName %s\n  User %s\n  IdentityFile %s\n  IdentitiesOnly yes\n  UserKnownHostsFile ~/.ssh/spot-known_hosts\n  StrictHostKeyChecking accept-new\n# END elanous-spot %s\n' "$host" "$host" "$host" "$tip" "$user" "$KEY" "$host"; cat "$tmp"; } > "$SSHCFG.spot.$$" && mv "$SSHCFG.spot.$$" "$SSHCFG"; rm -f "$tmp"; chmod 600 "$SSHCFG"
    ok=0; for _ in $(seq 1 18); do ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" true 2>/dev/null && { ok=1; break; }; sleep 10; done
    (( ok )) || die 1 "tailnet ssh $host failed (3 min)"
    scp -q -o BatchMode=yes "$HERE/spot-notice-watch.sh" "$host:.elanous/spot/spot-notice-watch.sh" || die 1 "watcher copy failed"
    ssh -o BatchMode=yes "$host" "chmod +x ~/.elanous/spot/spot-notice-watch.sh; sudo systemd-run --unit elanous-spot-notice --property=Restart=always --uid=\$(id -u) \$HOME/.elanous/spot/spot-notice-watch.sh $host $prov" >/dev/null 2>&1 \
      || ssh -o BatchMode=yes "$host" "nohup ~/.elanous/spot/spot-notice-watch.sh $host $prov >/dev/null 2>&1 &" || die 1 "watcher start failed"
    pip=$(pubip | awk '{print $2}')
    jq -nc --arg t "$tip" --arg p "${pip:-}" '{tailnetIp:$t,publicIp:$p}' ;;

  version)
    # spot onboarding «catch-up»: a spot worker boots from the daily worker golden image (RES golden-daily) — the installed eln must run
    # (rail-catchup.py admits a fixed host list; a disposable worker is not on it)
    v=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" 'eln --version' 2>/dev/null | tail -1) || die 1 "eln does not run on $host"
    [[ $v =~ [0-9a-f]{40} ]] || die 1 "eln --version unreadable: ${v:0:120}"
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
    id=$(date +%s)-$RANDOM
    out=$(ssh -o BatchMode=yes -o ConnectTimeout=10 "$host" "bash -s" 2>&1 <<EOS
set -e; cd $repo; timeout 120 git fetch -q origin main
w=/tmp/elanous-spot-$step-$id; git worktree add -q --detach \$w FETCH_HEAD; cd \$w
s=\$(date +%s); timeout 600 bun install --frozen-lockfile >/dev/null 2>&1 || true
set +e; timeout 900 bun test $tests > /tmp/elanous-spot-$id.log 2>&1; rc=\$?; tail -4 /tmp/elanous-spot-$id.log
sha=\$(git rev-parse HEAD); cd $repo; git worktree remove --force \$w
echo "SPOT_TASK sha=\$sha secs=\$((\$(date +%s)-s)) rc=\$rc"; exit \$rc
EOS
); rc=$?
    printf '%s\n' "$out" | tail -5 >&2
    (( rc == 0 )) || die 1 "task failed on $host: $(tail -1 <<<"$out")"
    jq -nc --arg l "$(grep SPOT_TASK <<<"$out" | tail -1)" --arg t "$tests" '{task:$l,tests:$t}' ;;

  notice)
    out=$(ssh -o BatchMode=yes -o ConnectTimeout=6 "$host" 'cat ~/.elanous/spot/notice.json 2>/dev/null || echo "{\"notice\":null}"' 2>/dev/null) || die 5 "unreachable"
    tail -1 <<<"$out" ;;

  simulate)
    ssh -o BatchMode=yes -o ConnectTimeout=8 "$host" "~/.elanous/spot/spot-notice-watch.sh $host sim --simulate" | tail -1 ;;

  cloud)
    case $prov in
      aws) out=$(timeout 40 aws ec2 describe-instances --region "$region" --filters "Name=tag:elanous-host,Values=$host" "Name=tag:owner,Values=$OWNER" \
                 --query 'Reservations[].Instances[].[State.Name,StateReason.Code,InstanceLifecycle]' --output text 2>/dev/null) || die 1 "probe failed"
           st=$(awk '$1!="terminated"{print; exit}' <<<"$out"); [[ -n $st ]] || st=$(head -1 <<<"$out")
           [[ -n $st ]] || { jq -nc '{state:"gone",reason:""}'; exit 0; }
           read -r s r _ <<<"$st"; jq -nc --arg s "$s" --arg r "${r:-}" '{state:$s,reason:$r}' ;;
      gcp) out=$(gc compute instances describe "elanous-$host" --zone "$zone" --format='value(status,lastStopTimestamp)'); rc=$?
           (( rc == 0 )) || { grep -q 'was not found' <<<"$out" && { jq -nc '{state:"gone",reason:""}'; exit 0; }; die 1 "probe failed"; }
           s=$(tail -1 <<<"$out" | awk '{print tolower($1)}'); jq -nc --arg s "$s" '{state:$s,reason:""}' ;;
    esac ;;

  terminate)
    [[ $host =~ ^spot- ]] || die 3 "refused: $host is not a spot-* host"
    case $prov in
      aws) # a failed describe is NOT «nothing to stop» (Terra #42562 must-fix 2 · an orphan VM is a money leak) → error, the retire retries
           iids=$(timeout 60 aws ec2 describe-instances --region "$region" --filters "Name=tag:elanous-host,Values=$host" "Name=tag:owner,Values=$OWNER" "Name=instance-state-name,Values=pending,running,stopping,stopped" \
                  --query 'Reservations[].Instances[].InstanceId' --output text 2>/dev/null) || die 1 "describe-instances failed for $host — not reporting terminated"
           [[ $iids == None ]] && iids=''
           if [[ -n $iids ]]; then
             timeout 15 ssh -o BatchMode=yes -o ConnectTimeout=6 -o ServerAliveInterval=3 -o ServerAliveCountMax=2 "$host" 'sudo nohup tailscale logout >/dev/null 2>&1 &' >/dev/null 2>&1 || true   # drop the tailnet node
             timeout 60 aws ec2 terminate-instances --region "$region" --instance-ids $iids >/dev/null 2>&1 || die 1 "terminate failed"
             timeout 300 aws ec2 wait instance-terminated --region "$region" --instance-ids $iids 2>/dev/null || die 1 "$iids not terminated in 300 s — the retire retries"
           fi ;;
      gcp) lab=$(gc compute instances describe "elanous-$host" --zone "$zone" --format='value(labels.owner,labels.elanous-host)'); grc=$?
           if (( grc != 0 )) && [[ $lab != *"was not found"* ]]; then die 1 "describe failed for elanous-$host — not reporting terminated"; fi
           lab=$(tail -1 <<<"$lab")
           if (( grc == 0 )); then
             [[ $lab == "$OWNER"*"$host" ]] || die 3 "refused: elanous-$host labels «$lab» are not owner=$OWNER/$host"
             timeout 15 ssh -o BatchMode=yes -o ConnectTimeout=6 -o ServerAliveInterval=3 -o ServerAliveCountMax=2 "$host" 'sudo nohup tailscale logout >/dev/null 2>&1 &' >/dev/null 2>&1 || true
             gc compute instances delete "elanous-$host" --zone "$zone" >/dev/null || die 1 "delete failed"
           fi ;;
      *) die 2 "provider $prov" ;;
    esac
    if [[ -f $SSHCFG ]]; then tmp=$(mktemp); awk -v h="$host" '$0=="# BEGIN elanous-spot " h {s=1} !s {print} $0=="# END elanous-spot " h {s=0}' "$SSHCFG" > "$tmp" && mv "$tmp" "$SSHCFG" && chmod 600 "$SSHCFG"; fi
    join_key_drop "$host"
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
      timeout 60 gcloud compute instances remove-labels "$nm" --zone "$lc" --project "${gproj:-pearlplaygroud}" --labels=elanous-keep-on --quiet >/dev/null 2>&1 || die 1 "keep-on label removal failed"
    else die 2 "provider $p"; fi
    "$SSD/OP/tools/cloud-vm.sh" stop "$host" --apply --reason "$(j .reason)" --source guardian-spot-stepdown >&2 || die 1 "cloud-vm.sh stop $host failed"
    jq -nc --arg h "$host" '{stopped:$h}' ;;

  list)
    case $prov in
      aws) aws ec2 describe-instances --region "$region" --filters "Name=tag:owner,Values=$OWNER" "Name=instance-state-name,Values=pending,running,stopping,stopped" \
             --query 'Reservations[].Instances[].{host:Tags[?Key==`elanous-host`]|[0].Value,instanceId:InstanceId,state:State.Name,type:InstanceType,zone:Placement.AvailabilityZone}' --output json 2>/dev/null \
             | jq -c '{instances:.}' || die 1 "list failed" ;;
      gcp) gc compute instances list --filter "labels.owner=$OWNER" --format=json | jq -c '{instances:[.[]|{host:.labels["elanous-host"],instanceId:.name,state:(.status|ascii_downcase),type:(.machineType|split("/")|last),zone:(.zone|split("/")|last)}]}' || die 1 "list failed" ;;
    esac ;;

  *) die 2 "unknown step $step" ;;
esac
