// Host coordination in the generated bash wrapper, including callers outside the TUI.
// Use the lease wrapper's existing flock/perl primitives (fd 9).
import { liveHqGatePolicy } from '../hq-query-gate/index.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../nexus/default-port.js';

export function hostGateLines(): string[] {
  const p = liveHqGatePolicy();
  return [
    `cli_cap=${p.cliStartsPerMinute} gather=${p.mailGatherMs / 1000} read_ttl=${p.hostReadSeconds} stale_ttl=${p.hostStaleSeconds}`,
    `loopback=http://127.0.0.1:${DEFAULT_NEXUS_HTTP_PORT}`,
    String.raw`# HQ-HOST-SNAPSHOTS (hq-ledger liveSyncRun). The holder file is host-wide. Keep private data partitioned by holder and endpoint.
host_prepare() {
  local key
  key=$(printf '%s\n' "$hq" "$GATE_DOMAIN" "${'$'}{ELANOUS_HQ_GATE_URL:-}" | cksum | cut -d' ' -f1)
  pool="$CACHE.gate/$key"
  (umask 077; mkdir -p "$pool") || return 1
}
host_lock() {
  [ "$LOCK_KIND" != none ] || return 1
  exec 9>>"$1" || return 1
  local start; start=$(date +%s)
  while ! os_try; do
    [ $(( $(date +%s) - start )) -lt "$STALE" ] || { exec 9>&-; return 1; }
    sleep 0.05
  done
  ASK_TOKEN=os
}
# The audit append is the reservation. Only the last cli_cap rows can affect admission.
reserve_cli() {
  local now t rest recent n=0 f="$CACHE.gate/fallback.log"
  host_lock "$CACHE.gate/cli.lock" || return 1
  now=$(date +%s) || return 1
  if [ -f "$f" ]; then
    recent=$(tail -n "$cli_cap" "$f") || return 1
    while read -r t rest; do
      [[ "$t" =~ ^[0-9]+$ ]] || continue
      if [ "$((now-t))" -lt 60 ]; then n=$((n+1)); fi
    done <<< "$recent"
  fi
  [ "$n" -lt "$cli_cap" ] || return 1
  printf '%s %s %s %s\n' "$now" "$SEAT" "$command_word" "$gate_status" >> "$f" || return 1
  lock_give
}
snapshot_ok() { grep -q '^ELN-HQ-ANSWER {"ok":true,"result":' "$1" 2>/dev/null; }
snapshot_hit() {
  local age
  age=$(age_of "$snapshot") || return 1
  [ "$age" -ge 0 ] && [ "$age" -lt "$1" ] && snapshot_ok "$snapshot"
}
snapshot_store() {
  snapshot_ok "$1" && mv -f "$1" "$snapshot" && rm -f "$snapshot.failed"
}
# One kernel lock per host poll. A leader takes the waiting envelopes, publishes
# one result per caller, then releases the lock. A dead leader cannot own it.
mail_poll() {
  local base=$1 dir file row i=0 st code data
  local files=() args=(--data-urlencode "host=$(hostname -s || hostname)")
  dir=$(mktemp -d "$pool/mail.XXXXXXXX") || return 1
  printf '%s:%s:%s:%s\n' "$SEAT" "$5" "$7" "${'$'}{9:-}" > "$dir/tmp" && mv "$dir/tmp" "$dir/in" || return 1
  host_lock "$pool/mail.lock" || return 1
  if [ ! -f "$dir/out" ] && [ -f "$dir/in" ]; then
    sleep "$gather"
    for file in "$pool"/mail.*/in; do
      [ -f "$file" ] || continue
      if [ "$(age_of "$file")" -gt "$STALE" ]; then rm -f "$file"; continue; fi
      read -r row < "$file" || continue
      files+=("${'$'}{file%/in}")
      args+=(--data-urlencode "mail=$row")
      mv "$file" "${'$'}{file%/in}/sent"
      [ "${'$'}{#files[@]}" -lt 64 ] || break
    done
    if [ "${'$'}{#files[@]}" -eq 0 ]; then lock_give; rm -rf "$dir"; return 1; fi
    st=$(gate_fetch "$base" "$dir" "${'$'}{args[@]}")
    [[ "$st" =~ ^[0-9]{3}$ ]] || st=error
    if [ "$st" = 200 ] && grep -qi "^x-eln-mail: ${'$'}{#files[@]}[[:space:]]*$" "$dir/h"; then
      while read -r row && [ "$i" -lt "${'$'}{#files[@]}" ]; do
        printf '%s %s\n' "$st" "$row" > "${'$'}{files[i]}/out"
        i=$((i+1))
      done < "$dir/b"
    fi
    for file in "${'$'}{files[@]}"; do [ -s "$file/out" ] || echo "$st retry" > "$file/out"; done
  fi
  lock_give
  if [ ! -s "$dir/out" ]; then rm -rf "$dir"; return 1; fi
  read -r gate_last code data < "$dir/out"
  if [ "$gate_status" = none ]; then gate_status=$gate_last; else gate_status="$gate_status,$gate_last"; fi
  rm -rf "$dir"
  [[ "$code" =~ ^[0-9]+$ ]] && [ -n "$data" ] || return 1
  gate_rc=$code
  printf '%s' "$data" | base64 -d 2>/dev/null || printf '%s' "$data" | base64 -D
}
gate_fetch() {
  local base=$1 d=$2 encoded
  shift 2
  if [ -n "$base" ]; then
    curl -sS -G -H "x-eln-version: $client_version" --connect-timeout 3 --max-time "${'$'}{ELANOUS_HQ_GATE_MAX_TIME:-6}" -o "$d/b" -D "$d/h" -w '%{http_code}' "$@" "$base/hq/q" 2>/dev/null
    return
  fi
  # No MagicDNS at provisioning. Use the same authenticated SSH hop to reach
  # the resident loopback gate. No port listener or persistent tunnel.
  printf -v encoded '%q ' "$@"
  ssh "${'$'}{ssh_mux[@]}" -o BatchMode=yes -o ConnectTimeout=3 "$hq" "test ! -e \"\$HOME/.elanous/hq/WRITE-FREEZE\" && curl -sSG -i -H 'x-eln-version: $client_version' --max-time 6 $encoded $loopback/hq/q" > "$d/http" 2>/dev/null || return 1
  sed '/^[[:space:]]*$/q' "$d/http" > "$d/h"
  sed '1,/^[[:space:]]*$/d' "$d/http" > "$d/b"
  awk 'NR==1 && /^HTTP\// {print $2}' "$d/h"
}
`,
  ];
}
