#!/usr/bin/env bash
# spot-notice-watch.sh <host> <gcp|aws|sim> [--simulate] — runs ON a guardian spot worker (GUARDIAN-SPOT-WORKERS).
# Polls the cloud's «going away» signal every POLL seconds and writes ONE file the HQ watch graph reads over ssh:
#   ~/.elanous/spot/notice.json = {schema:1,host,provider,reason,source,noticeAt,goneBy}
#   gcp: metadata instance/preempted = TRUE (≈30 s left) · instance/maintenance-event ≠ NONE (live migration/terminate)
#   aws: IMDSv2 spot/instance-action (2 min notice · its «time» = goneBy)
# It also drops ~/.elanous/spot/draining so local runners can refuse new work at once (the HQ fact follows within a minute).
# locate = write the checkout that holds the notifier to ~/.elanous/spot/notifier; exit 1 when no copy exists (SPOT-NOTICE-PATH).
# test = locate, then send HQ a «test» signal: HQ answers and changes nothing. It is not a notice and leaves no notice file.
# --simulate writes a sim notice (goneBy = now + 120 s) and exits — the live drill (대표 «언제든지 종료될 수 있는 VM»).
set -u
host=${1:?host}; prov=${2:?provider}; mode=${3:-}
D=$HOME/.elanous/spot; mkdir -p "$D"; POLL=${4:-1}; repo=${5:-}
# The product install moves with every release and the worker checkout may be bare, so a path is used only when the program is there.
locate() {
  local r
  for r in "$HOME/.local/share/elanous/current/node_modules/elanous" "$repo"; do
    [[ -n $r && -f $r/src/worker/spot-notify.ts ]] && { printf '%s\n' "$r" > "$D/notifier"; return 0; }
  done
  rm -f "$D/notifier"; echo "no spot-notify.ts on this host" >&2; return 1
}
notify_hq() {
  locate || return 1
  PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH" bun "$(cat "$D/notifier")/src/worker/spot-notify.ts" "$host" "$1" "$2" "$prov"
}
iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ; }
write() { # reason source goneByEpoch
  local now; now=$(date +%s); local t="$D/notice.json.$$"
  printf '{"schema":1,"host":"%s","provider":"%s","reason":"%s","source":"%s","noticeAt":"%s","goneBy":"%s","writer":"guardian.spot-watch"}\n' \
    "$host" "$prov" "$1" "$2" "$(iso "$now")" "$(iso "$3")" > "$t" && mv "$t" "$D/notice.json"
  : > "$D/draining"; cat "$D/notice.json"
}
if [[ $mode == --simulate ]]; then write spot-preempt sim $(( $(date +%s) + 120 )); exit 0; fi
if [[ $mode == locate ]]; then locate; exit; fi
if [[ $mode == test ]]; then notify_hq test "$(iso "$(date +%s)")"; exit; fi
while :; do
  if [[ -s $D/notice.json ]]; then
    if [[ ! -e $D/ack ]] && notify_hq interrupt "$(jq -r .goneBy "$D/notice.json")"; then touch "$D/ack"; fi
    sleep "$POLL"; continue
  fi   # one notice per life — the machine is going away
  case $prov in
    gcp)
      p=$(curl -fs -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/preempted 2>/dev/null)
      [[ $p == TRUE ]] && write spot-preempt gcp-metadata $(( $(date +%s) + 30 ))
      if [[ -s $D/notice.json ]]; then continue; fi
      m=$(curl -fs -m 3 -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/maintenance-event 2>/dev/null)
      [[ -n $m && $m != NONE && $m != MIGRATE_ON_HOST_MAINTENANCE ]] && write maintenance gcp-metadata $(( $(date +%s) + 60 ))
      if [[ -s $D/notice.json ]]; then continue; fi ;;
    azure)
      a=$(curl -fs -m 3 -H 'Metadata: true' 'http://169.254.169.254/metadata/scheduledevents?api-version=2020-07-01')
      if t=$(jq -er '[.Events[]? | select(.EventType == "Preempt" or .EventType == "Terminate")][0].NotBefore | strings' <<<"$a") && e=$(date -u -d "$t" +%s); then
        write spot-preempt azure-scheduled-event "$e"
        notify_hq interrupt "$t" && touch "$D/ack"
      fi ;;
    aws)
      tok=$(curl -fs -m 1 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 300' http://169.254.169.254/latest/api/token) || { sleep "$POLL"; continue; }
      metadata() { curl -fs -m 1 -H "X-aws-ec2-metadata-token: $tok" "http://169.254.169.254/latest/meta-data/$1"; }
      a=$(metadata spot/instance-action)
      if t=$(jq -er 'select(.action == "terminate" or .action == "stop" or .action == "hibernate") | .time | strings' <<<"$a") && e=$(date -u -d "$t" +%s); then
        write spot-preempt aws-instance-action "$e"
        notify_hq interrupt "$t" && touch "$D/ack"
      elif [[ ! -e $D/warned ]] && t=$(metadata events/recommendations/rebalance | jq -er '.noticeTime | strings') && date -d "$t" >/dev/null; then
        : > "$D/draining"
        notify_hq rebalance "$t" && touch "$D/warned"
      fi ;;
  esac
  sleep "$POLL"
done
