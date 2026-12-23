#!/usr/bin/env bash
# spot-notice-watch.sh <host> <gcp|aws|sim> [--simulate] — runs ON a guardian spot worker (GUARDIAN-SPOT-WORKERS).
# Polls the cloud's «going away» signal every POLL seconds and writes ONE file the HQ watch graph reads over ssh:
#   ~/.elanous/spot/notice.json = {schema:1,host,provider,reason,source,noticeAt,goneBy}
#   gcp: metadata instance/preempted = TRUE (120 s left when launched with that notice, else ≈30 s) · instance/maintenance-event ≠ NONE (live
#        migration/terminate). A connection that stays open brings `preempted` at the moment it changes; while there is none it is asked every POLL.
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
# Say it to HQ. A signal HQ did not take is said again after 1, 2, 4 … 60 seconds, not on every pass (2,689 refusals from one machine on
# 12-23). Another signal starts anew: a reclaim after advice goes out at once.
tell() { # signal time
  [[ ${told:-} == "$1" ]] || { told=$1; wait=0; next=0; }
  (( SECONDS >= next )) || return 1
  notify_hq "$1" "$2" && return 0
  wait=$(( wait ? wait * 2 : 1 )); (( wait > 60 )) && wait=60; next=$(( SECONDS + wait )); return 1
}
iso() { date -u -d "@$1" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -r "$1" +%Y-%m-%dT%H:%M:%SZ; }
write() { # reason source goneByEpoch
  local now; now=$(date +%s); local t="$D/notice.json.$$.$RANDOM"
  printf '{"schema":1,"host":"%s","provider":"%s","reason":"%s","source":"%s","noticeAt":"%s","goneBy":"%s","writer":"guardian.spot-watch"}\n' \
    "$host" "$prov" "$1" "$2" "$(iso "$now")" "$(iso "$3")" > "$t" && mv "$t" "$D/notice.json"
  : > "$D/draining"; cat "$D/notice.json"
}
GCP=http://metadata.google.internal/computeMetadata/v1/instance
gcp_reclaimed() { # one notice per life; the time left is what the launch asked for, and 30 s when the machine does not know
  local left; left=$(curl -fs -m 1 -H 'Metadata-Flavor: Google' "$GCP/attributes/elanous-notice-sec" 2>/dev/null)
  [[ $left =~ ^[1-9][0-9]{0,2}$ ]] || left=30
  [[ -s $D/notice.json ]] || write spot-preempt gcp-metadata $(( $(date +%s) + left ))
}
# Waits for the change on one open connection. The server answers after 60 s without one, so a dead connection is noticed. It ends on an error or
# a strange answer. Source: docs.cloud.google.com/compute/docs/metadata/querying-metadata#waitforchange (last_etag: a change in between is not lost)
gcp_hear() {
  local etag=NONE r new v at
  while kill -0 $$ 2>/dev/null && [[ ! -s $D/notice.json ]]; do
    at=$SECONDS
    r=$(curl -fs -D - -m 75 -H 'Metadata-Flavor: Google' "$GCP/preempted?wait_for_change=true&timeout_sec=60&last_etag=$etag" 2>/dev/null) || return
    r=${r//$'\r'/}; v=${r##*$'\n'}
    [[ $v == TRUE ]] && { gcp_reclaimed; return; }
    new=$(sed -n 's/^[Ee][Tt][Aa][Gg]: *//p' <<<"$r")
    [[ $v == FALSE && -n $new ]] || return
    [[ $new == "$etag" ]] && (( SECONDS - at < 2 )) && return   # it does not wait
    etag=$new
  done
}
if [[ $mode == --simulate ]]; then write spot-preempt sim $(( $(date +%s) + 120 )); exit 0; fi
if [[ $mode == locate ]]; then locate; exit; fi
if [[ $mode == test ]]; then notify_hq test "$(iso "$(date +%s)")"; exit; fi
while :; do
  if [[ -s $D/notice.json ]]; then
    if [[ ! -e $D/ack ]] && tell interrupt "$(jq -r .goneBy "$D/notice.json")"; then touch "$D/ack"; fi
    sleep "$POLL"; continue
  fi   # one notice per life — the machine is going away
  case $prov in
    gcp)
      if [[ -z ${ear:-} ]] || ! kill -0 "$ear" 2>/dev/null; then   # nobody listens: ask, and try to listen again once in a while
        p=$(curl -fs -m 3 -H 'Metadata-Flavor: Google' "$GCP/preempted" 2>/dev/null)
        [[ $p == TRUE ]] && gcp_reclaimed
        if [[ -z ${ear:-} ]] || (( SECONDS >= again )); then gcp_hear & ear=$!; again=$(( SECONDS + 30 )); fi
      fi
      if [[ -s $D/notice.json ]]; then continue; fi
      m=$(curl -fs -m 3 -H 'Metadata-Flavor: Google' "$GCP/maintenance-event" 2>/dev/null)
      [[ -n $m && $m != NONE && $m != MIGRATE_ON_HOST_MAINTENANCE ]] && write maintenance gcp-metadata $(( $(date +%s) + 60 ))
      if [[ -s $D/notice.json ]]; then continue; fi ;;
    azure)
      a=$(curl -fs -m 3 -H 'Metadata: true' 'http://169.254.169.254/metadata/scheduledevents?api-version=2020-07-01')
      if t=$(jq -er '[.Events[]? | select(.EventType == "Preempt" or .EventType == "Terminate")][0].NotBefore | strings' <<<"$a") && e=$(date -u -d "$t" +%s); then
        write spot-preempt azure-scheduled-event "$e"
        tell interrupt "$t" && touch "$D/ack"
      fi ;;
    aws)
      tok=$(curl -fs -m 1 -X PUT -H 'X-aws-ec2-metadata-token-ttl-seconds: 300' http://169.254.169.254/latest/api/token) || { sleep "$POLL"; continue; }
      metadata() { curl -fs -m 1 -H "X-aws-ec2-metadata-token: $tok" "http://169.254.169.254/latest/meta-data/$1"; }
      a=$(metadata spot/instance-action)
      if t=$(jq -er 'select(.action == "terminate" or .action == "stop" or .action == "hibernate") | .time | strings' <<<"$a") && e=$(date -u -d "$t" +%s); then
        write spot-preempt aws-instance-action "$e"
        tell interrupt "$t" && touch "$D/ack"
      elif [[ ! -e $D/warned ]] && t=$(metadata events/recommendations/rebalance | jq -er '.noticeTime | strings') && date -d "$t" >/dev/null; then
        # Advice does not close the machine: HQ gives it no new work for a time, and what runs here goes on.
        tell rebalance "$t" && touch "$D/warned"
      fi ;;
  esac
  sleep "$POLL"
done
