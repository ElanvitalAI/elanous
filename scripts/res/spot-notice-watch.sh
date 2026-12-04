#!/usr/bin/env bash
# spot-notice-watch.sh <host> <gcp|aws|sim> [--simulate] — runs ON a guardian spot worker (GUARDIAN-SPOT-WORKERS).
# Polls the cloud's «going away» signal every POLL seconds and writes ONE file the HQ watch graph reads over ssh:
#   ~/.elanous/spot/notice.json = {schema:1,host,provider,reason,source,noticeAt,goneBy}
#   gcp: metadata instance/preempted = TRUE (≈30 s left) · instance/maintenance-event ≠ NONE (live migration/terminate)
#   aws: IMDSv2 spot/instance-action (2 min notice · its «time» = goneBy)
# It also drops ~/.elanous/spot/draining so local runners can refuse new work at once (the HQ fact follows within a minute).
# --simulate writes a sim notice (goneBy = now + 120 s) and exits — the live drill (대표 «언제든지 종료될 수 있는 VM»).
set -u
host=${1:?host}; prov=${2:?provider}; mode=${3:-}
D=$HOME/.elanous/spot; mkdir -p "$D"; POLL=${SPOT_NOTICE_POLL_SEC:-5}
iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ; }
write() { # reason source goneByEpoch
  local now; now=$(date +%s); local t="$D/notice.json.$$"
  printf '{"schema":1,"host":"%s","provider":"%s","reason":"%s","source":"%s","noticeAt":"%s","goneBy":"%s","writer":"guardian.spot-watch"}\n' \
    "$host" "$prov" "$1" "$2" "$(iso "$now")" "$(iso "$3")" > "$t" && mv "$t" "$D/notice.json"
  : > "$D/draining"; cat "$D/notice.json"
}
if [[ $mode == --simulate ]]; then write spot-preempt sim $(( $(date +%s) + 120 )); exit 0; fi
while :; do
  [[ -s $D/notice.json ]] && { sleep 30; continue; }   # one notice per life — the machine is going away
  case $prov in
    gcp)
      p=$(curl -fs -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/preempted 2>/dev/null)
      [[ $p == TRUE ]] && write spot-preempt gcp-metadata $(( $(date +%s) + 30 ))
      m=$(curl -fs -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/maintenance-event 2>/dev/null)
      [[ -n $m && $m != NONE && $m != MIGRATE_ON_HOST_MAINTENANCE ]] && write maintenance gcp-metadata $(( $(date +%s) + 60 )) ;;
    aws)
      tok=$(curl -fs -m 3 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 300' http://169.254.169.254/latest/api/token 2>/dev/null)
      a=$(curl -fs -m 3 -H "X-aws-ec2-metadata-token: $tok" http://169.254.169.254/latest/meta-data/spot/instance-action 2>/dev/null)
      if [[ -n $a ]]; then
        t=$(sed -n 's/.*"time" *: *"\([^"]*\)".*/\1/p' <<<"$a"); e=$(date -u -d "$t" +%s 2>/dev/null || echo $(( $(date +%s) + 120 )))
        write spot-preempt aws-instance-action "$e"
      fi ;;
  esac
  sleep "$POLL"
done
