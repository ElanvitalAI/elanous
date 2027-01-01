#!/bin/zsh
# res-actuator.sh <step> <host> <leaseId> — the ONE seam through which the RES graphs touch a machine
# (src/res-graphs/res-nodes.ts · RES-READY-POOL-RESERVATION). Sims/test universe set ELANOUS_RES_ACTUATOR to a fake.
#   start|stop  → OP/tools/cloud-vm.sh --apply (cloud-vm.sh defaults to a dry run · writes the cloud cost ledger on start and stop)
#   sanitize    → ssh: stale /tmp pregate dirs · git worktree prune · disk ≥ 15% free · MemAvailable ≥ 4 GiB (no kill)
#   catchup     → RES/tools/rail-catchup.py (accepts the graph-issued permit RES/graph-state/rail-permits/<host>.json)
#   auth        → OP/tools/codex-mirror-push.sh <host> when present, else verify ~/.codex/auth.json on the host
#   smoke       → RES/tools/pregate.py <PR> --light --host <host> (PR = $ELANOUS_RES_SMOKE_PR or newest open non-draft PR)
#   inflight    → count of running pregate workers on the host (prints an integer)
#   map         → cloud-vm.sh map (the host table · CLOUD-VM-ROSTER)
#   roster      → raw running-VM rows from the cloud CLIs: «provider\tname\tstatus\ttype[\tkeep-off\tinstance-id]» · a failed provider prints «#probe-failed\t<p>»
#                 (aws column 5 = the elanous-keep-off tag or None — VM-MANUAL-START-LEASED reports a running VM that still carries it)
#                 (no judgement here — src/res-graphs/vm-roster.ts judges by graphs/policies/vm-roster.yaml)
#   signal      → ssh: /proc/loadavg · nproc · process-name counts (the work signal)
#   roster-stop → cloud-vm.sh stop --apply (meter ledger · refuses PROTECT) · $3 = the roster reason tag
#   stop-guard  → OP/tools/vm-stop-guard.py --dry-run (exit 0 allow · 3 deny: the host is a land/ratchet/tsc/gate/rehearsal lane host)
#   state       → cloud-vm.sh status <host> (read-only · the 6th column is the cloud state) · GUARDIAN-VM-AUTOSCALE-ONOFF verify
#   image       → TODO actuator (golden image snapshot) — exits 3 until an image API is wired
set -u
export PATH=${ELANOUS_CLOUD_CLI_DIR:+$ELANOUS_CLOUD_CLI_DIR:}$HOME/.bun/bin:$HOME/.local/bin:$HOME/.local/share/elanous/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/snap/bin   # /snap/bin = gcloud on a Linux HQ (12-04: without it the gcp roster probe failed and the VM budget pace missed every GCP VM)
step=${1:?step}; host=${2:?host}; lease=${3:-manual}
SS=${ELANOUS_SEAT_STATE:-$HOME/elanous-hq/seat-state}
ssh_() { ssh -o BatchMode=yes -o ConnectTimeout=8 "$host" "$@"; }
case $step in
  start) exec "$SS/OP/tools/cloud-vm.sh" start "$host" --apply --reason "res lease $lease" --source res-graph ;;
  stop)  exec "$SS/OP/tools/cloud-vm.sh" stop "$host" --apply --reason "res lease $lease end" --source res-graph ;;
  sanitize)
    for i in {1..30}; do ssh_ true 2>/dev/null && break; sleep 10; done   # late boot: ssh up to 5 min
    ssh_ 'set -e
      find /tmp -maxdepth 1 -name "pregate-*" -mtime +1 -exec rm -rf {} + 2>/dev/null || true
      find /tmp -maxdepth 1 -name "elanous-*" -mtime +1 -exec rm -rf {} + 2>/dev/null || true
      for r in ~/elanous-hq/repo.git ~/elanous-hq/repo-fresh.git; do [ -d "$r" ] && git -C "$r" worktree prune || true; done
      pct=$(df -P ~ | awk "NR==2{gsub(\"%\",\"\",\$5); print 100-\$5}")
      os=$(uname -s | tr "[:upper:]" "[:lower:]")
      if [ "$os" = "darwin" ]; then
        total=$(sysctl -n hw.memsize)
        mem=$(LC_ALL=C memory_pressure | awk -v total="$total" "
          /^System-wide memory free percentage: [0-9]+%$/ && total ~ /^[0-9]+$/ {
            print int(total * \$NF / 100 / 1073741824); measured=1
          }
          END { if (!measured) exit 1 }
        ") || { echo "Unable to measure available macOS memory" >&2; exit 1; }
      else
        mem=$(awk "/MemAvailable/{print int(\$2/1048576)}" /proc/meminfo 2>/dev/null || echo 99)
      fi
      els_sys="na"; pty_ok="na"; ts_ok="na"
      if [ "$os" = "linux" ]; then
        systemctl --user is-active --quiet elanous-els.service 2>/dev/null && els_sys="active" || els_sys="inactive"
        (command -v bun >/dev/null 2>&1 && bun -e "import(\"node-pty\").then(()=>process.exit(0)).catch(()=>process.exit(1))" 2>/dev/null) && pty_ok="ok" || pty_ok="missing"
        tailscale status >/dev/null 2>&1 && ts_ok="online" || ts_ok="offline"
      fi
      echo "{\"diskFreePct\":$pct,\"memAvailGiB\":$mem,\"os\":\"$os\",\"elsSystemd\":\"$els_sys\",\"nodePty\":\"$pty_ok\",\"tailscale\":\"$ts_ok\"}"
      [ "$pct" -ge 15 ] && [ "$mem" -ge 4 ]' ;;
  catchup) exec python3 "$SS/RES/tools/rail-catchup.py" --host "$host" --ssh-wait 300 ;;
  auth)
    if [ -x "$SS/OP/tools/codex-mirror-push.sh" ]; then exec "$SS/OP/tools/codex-mirror-push.sh" "$host"; fi
    ssh_ 'test -s ~/.codex/auth.json && echo codex-auth-present' ;;
  smoke)
    pr=${ELANOUS_RES_SMOKE_PR:-$(gh pr list --repo joosung80/elanous-agent --state open --search draft:false -L 1 --json number -q '.[0].number' 2>/dev/null)}
    [ -n "$pr" ] || { echo "no smoke PR" >&2; exit 2; }
    exec python3 "$SS/RES/tools/pregate.py" "$pr" --light --host "$host" ;;
  inflight) ssh_ 'ps -eo args | grep -c "[h]eavy-slot.py --class review"' 2>/dev/null || echo 0 ;;
  map) exec "$SS/OP/tools/cloud-vm.sh" map ;;
  roster)
    setopt pipefail   # a failed cloud CLI must surface as #probe-failed, not as awk exit 0
    # the roster READS — its legacy (human-session) SA is the reader (guardian-sa · compute.viewer), never the actor
    GPROJ=${ELANOUS_GCP_PROJECT:-example-project}; GSA=${ELANOUS_GCP_SA:-guardian-sa@$GPROJ.iam.gserviceaccount.com}
    AWSR=${ELANOUS_AWS_REGION:-ap-northeast-2}; AZRG=${ELANOUS_AZ_RG:-RG-ELANOUS-PROOF}; bad=0
    # GCP-KEYLESS-AUTOMATION-AUTH: the reader SA by WIF (no human session) when configured · unmeasurable → #probe-failed (never 0 VMs)
    # fail closed: helper not run / crashed / no mode = #probe-failed (never the human session · never 0 VMs)
    GCP_AUTH_MODE=; kl=
    if [[ -n ${ELANOUS_GCP_KEYLESS_ENV:-} ]]; then kl=$("$ELANOUS_GCP_KEYLESS_ENV" --role reader 2>/dev/null) || GCP_AUTH_MODE=unmeasurable
    else kl=$(bun "${0:A:h}/../lib/gcp-keyless-env.ts" --role reader 2>/dev/null) || GCP_AUTH_MODE=unmeasurable; fi
    [[ -z $GCP_AUTH_MODE ]] && eval "$kl"
    [[ ${GCP_AUTH_MODE:-} == wif ]] && GSA=
    [[ ${GCP_AUTH_MODE:-} == wif || ${GCP_AUTH_MODE:-} == legacy ]] || GCP_AUTH_MODE=unmeasurable
    if [[ ${GCP_AUTH_MODE:-} == unmeasurable ]]; then print "#probe-failed\tgcp"; bad=$((bad+1))
    else gcloud compute instances list --project "$GPROJ" ${GSA:+--impersonate-service-account=$GSA} --format='value(name,status,machineType.basename())' 2>/dev/null \
      | awk -F'\t' 'NF>=2{printf "gcp\t%s\t%s\t%s\n",$1,tolower($2),$3}' || { print "#probe-failed\tgcp"; bad=$((bad+1)); }; fi
    aws ec2 describe-instances --region "$AWSR" --filters Name=instance-state-name,Values=pending,running,stopping \
      --query 'Reservations[].Instances[].[Tags[?Key==`Name`].Value|[0],State.Name,InstanceType,InstanceId,Tags[?Key==`elanous-keep-off`].Value|[0]]' --output text 2>/dev/null \
      | awk -F'\t' 'NF>=3{n=($1=="None"||$1=="")?$4:$1; printf "aws\t%s\t%s\t%s\t%s\t%s\n",n,$2,$3,($5==""?"None":$5),$4}' || { print "#probe-failed\taws"; bad=$((bad+1)); }
    az vm list -d -g "$AZRG" --query '[].[name,powerState,hardwareProfile.vmSize]' -o tsv 2>/dev/null \
      | awk -F'\t' 'NF>=2{s=($2 ~ /running$/)?"running":(($2 ~ /stopped$/)?"stopped(billing)":"deallocated"); printf "azure\t%s\t%s\t%s\n",$1,s,$3}' || { print "#probe-failed\tazure"; bad=$((bad+1)); }
    [ $bad -lt 3 ] ;;
  # Work started by hand over ssh is in no HQ ledger. Such a run writes ~/.cache/elanous-hand-work/<its pid>; only a live pid counts.
  # «hand-work N» has no leading count on purpose: the lines above it are «count process», read by parseWorkSignal.
  signal) ssh_ 'cat /proc/loadavg; nproc; ps -eo comm= | sort | uniq -c
      n=0; for f in "$HOME"/.cache/elanous-hand-work/[0-9]*; do [ -e "$f" ] || continue; if [ -d "/proc/${f##*/}" ]; then n=$((n+1)); else rm -f "$f"; fi; done; echo "hand-work $n"' ;;
  # GUARDIAN-HOST-ONBOARD-DOOR: one ssh round trip — os · cpus · ram · container runtime · wsl (JSON on the last line).
  # The onboarding driver (src/res-graphs/onboard-door.ts) reads it; a non-zero exit (ssh refused) = incident(detect).
  detect)
    ssh_ 'set -e
      os=$(uname -s | tr "[:upper:]" "[:lower:]")
      ct=none; wsl=false
      if [ "$os" = "darwin" ]; then
        rel=$(sw_vers -productVersion)
        cpus=$(sysctl -n hw.logicalcpu)
        ramB=$(sysctl -n hw.memsize)
        case "$ramB" in
          ""|*[!0-9]*) echo "Invalid macOS physical memory: $ramB" >&2; exit 1 ;;
        esac
        ram=$((ramB / 1073741824))
        # Docker and Podman clients on macOS manage Linux VMs.
      else
        rel=$(. /etc/os-release 2>/dev/null && echo "$ID" || echo unknown)
        cpus=$(nproc)
        ram=$(awk "/MemTotal/{print int(\$2/1048576)}" /proc/meminfo 2>/dev/null || echo 0)
        ramB=$(awk "/MemTotal/{print \$2*1024}" /proc/meminfo 2>/dev/null || echo 0)
        command -v docker >/dev/null 2>&1 && ct=docker
        command -v podman >/dev/null 2>&1 && ct=podman
        grep -qi microsoft /proc/version 2>/dev/null && wsl=true
      fi
      printf "{\"os\":\"%s-%s\",\"cpus\":%s,\"ramGiB\":%s,\"ramBytes\":%s,\"container\":\"%s\",\"wsl\":%s}\n" "$os" "$rel" "$cpus" "$ram" "$ramB" "$ct" "$wsl"' ;;

  roster-stop) exec "$SS/OP/tools/cloud-vm.sh" stop "$host" --apply --reason "$lease" --source vm-roster-graph ;;
  stop-guard) exec python3 "$SS/OP/tools/vm-stop-guard.py" --host "$host" --dry-run ;;
  state) exec "$SS/OP/tools/cloud-vm.sh" status "$host" ;;
  image) echo "image actuator not wired (TODO: AMI/GCE image snapshot)" >&2; exit 3 ;;
  *) echo "unknown step $step" >&2; exit 2 ;;
esac
