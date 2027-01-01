// REMOTE-HAND-TABS (대표 11-29 16:3x «mshq 부하가 커질 수 있으니 원격 탭으로도 띄워 달라 · HND 공간에 원격 탭을 같이») — a hand
// that runs on another els host (msb1 · minim5) while its mail, board and work ledger stay on HQ.
//
// S: hands are one pool on HQ (the HND space · seat-open door); every new hand was a local tab, so the HQ load grew with the pool.
// C: a remote eln TUI reads its own host's stores — `eln msg list` / `eln work next` there see an empty inbox and another board,
//    and the wake (eln-mail-watch) never reaches it. The 11-25 TC-H-REMOTE-1 tab worked through a hand-made `.hq-bin` wrapper.
// A: the hand door makes that wrapper itself for every remote hand (seats/<SEAT>/.hq-bin/eln · msg|work|release|checklist →
//    `ssh <hq> eln …` under the seat's name), opens the tab with `els new --host` on PATH=.hq-bin, and binds the registry row
//    to that host (host · els target · wake els) — msg-wake types into a remote eln tab (its mail lives on HQ).
//
// 세 얼굴: 관측 = registry row host ⊕ `els ls` remote panes ⊕ the first-turn readback (work-next row of the seat on HQ) ·
//          판단 근거 = burst-actuators.yaml lanes.hands placement · 수복과 인계 = a hand without a first turn is closed and
//          quarantined by the same pool rule (closer = `els pane close <host:address>`).
import { handTabGate } from '../host-readiness/hand-tab.js';
import { spawnTailnetStatus } from '../tailnet-status.js';
import { createHash } from 'node:crypto';
import { liveHqMailPolicy } from './hq-mail-policy.js';
import { HQ_READ_RUNTIMES } from './hq-ledger.js';
import { hostGateLines } from './host-gate.js';
import { gridSshWrapperControlLines } from '../../grid/ssh-broker.js';
import { HQ_FEDERATION_WORDS } from './cli-forward.js';
import { spawnSync } from 'node:child_process';
import { remoteEnsureCommand } from '../hand-workspace/index.js';
import { DEFAULT_SEAT_STATE_SEGMENTS } from '../resource-facts/defaults.js';
import { hostPath, hostPathShell } from '../../worker/host-layout.js';
import { DEFAULT_NEXUS_HTTP_PORT } from '../../nexus/default-port.js';

const SEAT = /^[A-Z][A-Z0-9_-]{0,63}$/;
const HOST = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const HQ_DIR_NAME = DEFAULT_SEAT_STATE_SEGMENTS[0]!;

export type RemoteHandPlatform = 'darwin' | 'linux';

const GATE_DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

/** HQ-QUERY-GATE (대표 12-02 «조회 관문을 둬서 캐시가 쓰이도록 · 원격손들») — the wrapper's read path: `release checklist status` · `work next` · `msg list`
 *  ⊕ (HQ-CLI-RESIDENT) the ledger door `work hq-tool` (seat ⊕ this host = the marks the ssh line sets) go to the HQ nexus (`GET https://<hq>.<tailnet domain>:31415/hq/q` · kit/hq-query-gate) — no ssh, no new process on HQ.
 *  Only a 200 with an exit code is an answer; anything else (nexus down · 400 not a gate query · 409 a claim · 503 busy ·
 *  curl missing · ELANOUS_HQ_GATE_OFF=1) uses the host-limited CLI fallback. ELANOUS_HQ_GATE_URL overrides the base. */
function hqGateLines(domain: string): string[] {
  return [
    `GATE_DOMAIN=${domain}`,
    'gate_try() {',
    '  local hq=$1; shift',
    '  [ -n "$read_kind" ] || [ "$1 $2" = "work hq-tool" ] || return 1',
    '  if [ "$1" = checklist ]; then set -- release "$@"; fi',
    '  [ -z "${ELANOUS_HQ_GATE_OFF:-}" ] || return 1',
    '  command -v curl >/dev/null 2>&1 || return 1',
    '  local ledger_gate_url=',
    '  [ -s "$GATE_CACHE" ] && ledger_gate_url=$(head -1 "$GATE_CACHE" 2>/dev/null | tr -d \'\\r\')',
    '  case "$ledger_gate_url" in',
    '    http://*|https://*) ledger_gate_url=${ledger_gate_url%/} ;;',
    '    *) ledger_gate_url= ;;',
    '  esac',
    `  local base="\${ledger_gate_url:-\${ELANOUS_HQ_GATE_URL:-\${GATE_DOMAIN:+https://$hq.$GATE_DOMAIN:${DEFAULT_NEXUS_HTTP_PORT}}}}" d st e a`,
    '  if [ -n "$via_ssh" ] || [ -z "$base" ]; then',
    '    [ "$1 $2" != "work hq-tool" ] || return 1',
    '    case "$1 $2" in "work next") ;; *) return 1 ;; esac',
    '    base=; via_ssh=1; mark_fallback',
    '  fi',
    '  gate_transport=gate; [ -n "$base" ] || gate_transport=ssh-gate',
    '  if [ "$1 $2 $3" = "work hq-tool seat-mail-rest" ] && [ "$4" = --args-b64 ] && [ "$6" = --surface ] && { [ "$#" = 7 ] || { [ "$#" = 9 ] && [ "$8" = --request-id ]; }; }; then',
    '    mail_poll "$base" "${@:2}"; return',
    '  fi',
    '  d=$(mktemp -d 2>/dev/null) || return 1',
    '  local args=(--data-urlencode "seat=$SEAT" --data-urlencode "host=$(hostname -s 2>/dev/null || hostname)")',
    '  if [ "$1 $2" = "work next" ]; then args+=(--data-urlencode "handModel=$hand_model"); fi',
    '  if [ "$read_kind" = checklist-status ]; then args+=(--data-urlencode "fresh=1"); fi',
    '  count=0; [ ! -s "$counter" ] || count=$(wc -c < "$counter")',
    '  args+=(--data-urlencode "sshFallbacks=$count")',
    '  for a in "$@"; do args+=(--data-urlencode "a=$a"); done',
    '  st=$(gate_fetch "$base" "$d" "${args[@]}") || st=error',
    '  case "$st" in [0-9][0-9][0-9]) gate_last=$st ;; *) gate_last=error ;; esac',
    '  if [ "$gate_status" = none ]; then gate_status=$gate_last; else gate_status="$gate_status,$gate_last"; fi',
    '  gate_rc=$(tr -d \'\\r\' < "$d/h" 2>/dev/null | grep -i \'^x-eln-exit:\' | tail -1 | sed \'s/^[^:]*: *//\')',
    '  if [ "$st" != 200 ] || ! printf \'%s\' "$gate_rc" | grep -qE \'^[0-9]+$\'; then rm -rf "$d"; return 1; fi',
    '  e=$(tr -d \'\\r\' < "$d/h" | grep -i \'^x-eln-stderr-b64:\' | tail -1 | sed \'s/^[^:]*: *//\')',
    '  [ -n "${ELANOUS_HQ_WRAPPER_TRACE:-}" ] && note "→ HQ gate $base (age $(tr -d \'\\r\' < "$d/h" | grep -i \'^x-eln-age-ms:\' | sed \'s/^[^:]*: *//\') ms)"',
    '  if [ -n "$snapshot" ]; then',
    '    if [ "$gate_rc" = 0 ] && snapshot_ok "$d/b"; then cp "$d/b" "$snapshot.$$" && snapshot_store "$snapshot.$$"',
    '    elif snapshot_hit "$stale_ttl"; then touch "$snapshot.failed"; transport=stale; cat "$snapshot"; rm -rf "$d"; exit 0; fi',
    '  fi',
    '  cat "$d/b"',
    '  [ -n "$e" ] && { printf \'%s\' "$e" | base64 -d 2>/dev/null || printf \'%s\' "$e" | base64 -D 2>/dev/null; } >&2',
    '  rm -rf "$d"',
    '  return 0',
    '}',
  ];
}

/** The wrapper a remote hand's tab puts first on PATH. Pure. The seat is fixed when the hand is made (Terra #40851 ①: the
 *  folder name of $PWD changed with every `cd` — a call from a worktree went to HQ under the worktree's name).
 *  CLOUD-VM-HAND-READY: one POSIX bash script for macOS and Linux (no /bin/zsh dependency · bash 3.2 safe).
 *
 *  HQ-FOLLOWS-LEASE (대표 12-02 «손 핸드오버» · cloud HQ mshq → gcp1): HQ is the current lease holder (`eln hq lease status`
 *  at the arbiter), not the host that made the hand — a planned or emergency HQ move needs no wrapper rewrite.
 *  S: every wrapper had `ssh <hq>` fixed at open; after a promote the hands would keep writing the old HQ's stores (lost after
 *     the mirror cut) or fail. C: the arbiter already names the holder, and a transfer has a window with no holder and a
 *     write freeze. A: resolve the holder per call · no holder / HQ freeze (exit 75 on HQ: `~/.elanous/hq/WRITE-FREEZE`) /
 *     ssh never connected → wait 10 s and re-resolve within a budget (40 s inside the in-process door's 60 s · 100 s from a
 *     shell) · then exit 255 with «connect to host … nothing ran» (the door reads it as unreachable, never a lost write) ·
 *     arbiter unreachable → the last holder seen (~/.elanous-hq-holder) → `hqSsh` (the HQ that made the hand).
 *  세 얼굴: 관측 = stderr wait lines ⊕ ELANOUS_HQ_WRAPPER_TRACE=1 «→ HQ <host>» · 판단 근거 = the arbiter's lease record ·
 *          수복과 인계 = wait ⊕ re-resolve; budget over → refusal «run the same command again», nothing written here. */
export function remoteHandWrapper(
  hqSsh: string,
  seat: string,
  hqSeatsRoot: string,
  opts: { readonly platform?: RemoteHandPlatform; readonly gateDomain?: string } = {},
): string {
  if (!HOST.test(hqSsh)) throw new Error(`remote hand: invalid hq ssh name ${hqSsh}`);
  if (!SEAT.test(seat)) throw new Error(`remote hand: invalid seat ${seat}`);
  if (/[\s'"$`\\]/.test(hqSeatsRoot)) throw new Error(`remote hand: unsafe seats root ${hqSeatsRoot}`);
  if (opts.gateDomain !== undefined && !GATE_DOMAIN.test(opts.gateDomain)) throw new Error(`remote hand: invalid gate domain ${opts.gateDomain}`);
  const ttl = liveHqMailPolicy().holderTtlSeconds;
  const script = [
    '#!/usr/bin/env bash',
    '# REMOTE-HAND-TABS · HQ-FOLLOWS-LEASE — written by the hand door (src/kit/remote-hand). Federation stores live on HQ:',
    '# Federation commands use this seat at HQ; everything else runs on this host.',
    '# HQ = the current lease holder (arbiter) · no holder / HQ write freeze / ssh down → wait and re-resolve, then exit 255.',
    `SEAT=${seat}`,
    'REAL="$HOME/.local/share/elanous/bin/eln"',
    'case "${1:-}" in',
    `  ${[...HQ_FEDERATION_WORDS].join('|')}) ;;`,
    '  *) exec "$REAL" "$@" ;;',
    'esac',
    "note() { printf 'eln(remote hand %s): %s\\n' \"$SEAT\" \"$*\" >&2; }",
    ...(seat.startsWith('HAND-') ? [handTabGate(liveHqMailPolicy().connectTimeoutMs)] : []),
    'command_word=$1',
    'transport=none gate_status=none read_kind= fallback=0',
    'case "$1 $2" in',
    '  "work next") read_kind=work-next ;;',
    '  "msg list") read_kind=msg-list ;;',
    '  "checklist status") read_kind=checklist-status ;;',
    '  "release checklist") [ "$3" != status ] || read_kind=checklist-status ;;',
    `  "work hq-tool") case "$3" in ${[...HQ_READ_RUNTIMES].join('|')}) read_kind=$3 ;; esac ;;`,
    'esac',
    'binding="${ELANOUS_STATE_DIR:-${ELANOUS_CONFIG_DIR:-$HOME/.elanous}}/hq-binding"',
    'counter="$binding/$SEAT.ssh"',
    // One atomic append per wrapper invocation, even if ssh itself fails or retries.
    'mark_fallback() {',
    '  [ "$fallback" = 0 ] || return 0',
    '  fallback=1',
    '  (umask 077; mkdir -p "$binding" && printf . >> "$counter") || note "HQ fallback counter unavailable"',
    '}',
    // Include the validated client version in forwarding audits.
    'client_version=$(python3 -c \'import json,re,sys; v=json.load(open(sys.argv[1])).get("version"); print(v if isinstance(v,str) and re.fullmatch(r"[0-9]+\\.[0-9]+\\.[0-9]+(?:[-+][0-9A-Za-z.+-]+)?",v) else "unknown")\' "$HOME/.local/share/elanous/current/node_modules/elanous/package.json" 2>/dev/null) || client_version=unknown',
    'case "$client_version" in ""|*[!a-zA-Z0-9.+-]*) client_version=unknown ;; esac',
    'audit_forward() {',
    '  local rc=$1 dir="$binding"',
    '  (umask 077; mkdir -p "$dir" && printf \'{"at":"%s","seat":"%s","command":"%s","transport":"%s","gateStatus":"%s","read":"%s","sshFallback":%s,"exit":%s,"clientVersion":"%s"}\\n\' "$(date -u +%FT%TZ)" "$SEAT" "$command_word" "$transport" "$gate_status" "$read_kind" "$fallback" "$rc"  "$client_version" >> "$dir/forward.jsonl") 2>/dev/null || note "HQ forwarding audit could not be written"',
    '}',
    'body_file=',
    'if [ "$1" = msg ] && [ "${2:-}" = post ]; then',
    '  args=()',
    '  while [ "$#" -gt 0 ]; do',
    '    case "$1" in',
    '      --) args+=("$@"); break ;;',
    '      --body-file) if [ "$#" -lt 2 ]; then args+=("$1"); break; fi; body_file=$2; args+=(--body-file -); shift 2 ;;',
    '      --body-file=*) body_file=${1#*=}; args+=(--body-file -); shift ;;',
    '      *) args+=("$1"); shift ;;',
    '    esac',
    '  done',
    '  set -- "${args[@]}"',
    'fi',
    'hand_model_q=',
    'if [ "$1 $2" = "work next" ]; then',
    '  hand_model=$(ELANOUS_HQ_FORWARDED=1 "$REAL" work hand-model 2>/dev/null || true)',
    '  hand_model=${hand_model:--}',
    '  printf -v hand_model_q "%q" "$hand_model"',
    'fi',
    `CACHE=${hostPathShell(hostPath('hq', { id: 'holder' }))}`, // HOST-LAYOUT-YAML: elan-workdir.yaml host_layout decides
    'mkdir -p "$(dirname "$CACHE")" 2>/dev/null || true', // a layout dir (after HOST-LAYOUT-MIGRATE) may not exist yet
    `GATE_CACHE=${hostPathShell(hostPath('hq', { id: 'gate-url' }))}`,
    'mkdir -p "$(dirname "$GATE_CACHE")" 2>/dev/null || true',
    "printf -v q '%q ' \"$@\"",
    'if [ "${ELANOUS_HQ_FORWARDED:-}" = 1 ]; then budget=${ELANOUS_HQ_WAIT_SECONDS:-40}; else budget=${ELANOUS_HQ_WAIT_SECONDS:-100}; fi',
    'deadline=$(( $(date +%s) + budget ))',
    // HQ-HOLDER-TTL-CACHE (12-10 msb1·minih load): every federation verb ran a full `eln hq lease status` cold start
    // (minih 30~50/min · 1~10 s at 50~200% CPU each). A holder seen < TTL s ago is reused; any failed hop (255/75) or
    // «no holder» re-asks the arbiter (skip_cache), so an HQ move is still followed within one retry. TTL 0 = always ask.
    `TTL=\${ELANOUS_HQ_HOLDER_TTL:-${ttl}}`,
    'case "$TTL" in \'\'|*[!0-9]*) TTL=' + ttl + ' ;; esac',
    'TTL=$(( 10#$TTL ))',
    'skip_cache=',
    'mtime_of() {',
    '  local m',
    '  case "$(uname -s)" in Darwin|*BSD) m=$(stat -f %m "$1" 2>/dev/null) ;; *) m=$(stat -c %Y "$1" 2>/dev/null) ;; esac',
    '  case "$m" in \'\'|*[!0-9]*) return 1 ;; esac',
    '  printf \'%s\' "$m"',
    '}',
    'age_of() { local m; m=$(mtime_of "$1") || return 1; printf \'%s\' $(( $(date +%s) - m )); }',
    'fresh_cache() {',
    '  [ "$TTL" -gt 0 ] && [ -z "$skip_cache" ] && [ -s "$CACHE" ] || return 1',
    '  local a',
    '  a=$(age_of "$CACHE") || return 1',
    '  [ "$a" -ge 0 ] && [ "$a" -lt "$TTL" ]',
    '}',
    // HQ-LEASE-ASK-CAP (12-16 minih load 180: 23~40 `hq lease status` children alive at once, some 17 min+). The ask had no
    // wall clock (bun cold start + arbiter ssh starve under load) and every call that missed the cache asked at once.
    // A: one asker per host — an OS lock (HQ-LEASE-ASK-OSLOCK · OP 12-16 21:0x): fd 9 on «$CACHE.ask.lock» locked with
    //    flock(2) (`flock -n 9`, else perl's flock on the same fd). The lock belongs to the open file description, which this
    //    shell and the ask child share: the kernel frees it when both are gone, so a dead asker never needs a takeover and
    //    a stopped (SIGSTOP) owner simply keeps it — no stale window. One lock protocol only (r1f · OP 12-16): neither tool →
    //    this host never asks the arbiter; the last holder seen (or the maker) is used and «$CACHE.ask.fallback» carries one
    //    «os-lock-unavailable» line (never silent).
    //    The ask runs in THIS shell (no subshell): SIGTERM at CAP s, SIGKILL after GRACE s more. The wrapper's EXIT trap
    //    (TERM/INT/HUP exit through it) stops a running ask and lets the lock go. On contention, wait for the peer.
    //    A cold caller may use its answer; a caller with an expired cache re-asks after the peer, whose answer may predate a move.
    // 세 얼굴: 관측 = stderr «arbiter ask over N s — stopped» ⊕ forward.jsonl ⊕ .ask.fallback · 판단 근거 = lock held ·
    //          ask elapsed · 수복과 인계 = last-seen holder fallback · the kernel frees a dead asker's lock.
    'CAP=${ELANOUS_HQ_LEASE_ASK_CAP:-20}',
    'case "$CAP" in \'\'|*[!0-9]*) CAP=20 ;; esac',
    'CAP=$(( 10#$CAP )); [ "$CAP" -gt 0 ] || CAP=20',
    'GRACE=3',
    'STALE=$(( CAP + GRACE + 10 ))',
    'LOCKF="$CACHE.ask.lock"',
    'ASK_PID= ASK_OUT= ASK_TOKEN=',
    'if command -v flock >/dev/null 2>&1; then LOCK_KIND=flock; elif command -v perl >/dev/null 2>&1; then LOCK_KIND=perl; else LOCK_KIND=none; fi',
    'if [ "$LOCK_KIND" = none ] && [ ! -e "$CACHE.ask.fallback" ]; then printf \'%s os-lock-unavailable: no flock or perl on PATH — the arbiter is not asked from this host; the last holder seen (or the maker) is used\\n\' "$(date -u +%FT%TZ)" > "$CACHE.ask.fallback" 2>/dev/null; fi',
    'os_try() {',
    '  case "$LOCK_KIND" in',
    '    flock) flock -n 9 ;;',
    '    perl) perl -MFcntl=:flock -e \'open(my $f, ">&=", 9) or exit 70; flock($f, LOCK_EX | LOCK_NB) or exit 75; exit 0\' ;;',
    '  esac',
    '}',
    'lock_take() {',
    '  [ "$LOCK_KIND" = none ] && return 1',
    '  exec 9>>"$LOCKF" || return 1',
    '  if os_try; then',
    '    ASK_TOKEN=os',
    // Old mkdir-lock tombstones are never the live OS lock; do not touch recent ones.
    '    local f age',
    '    for f in "$LOCKF".dead.* "$LOCKF".reap.* "$CACHE".ask.dead.* "$CACHE".ask.reap.*; do',
    '      [ -e "$f" ] || continue',
    '      age=$(age_of "$f") || continue',
    '      [ "$age" -gt "$STALE" ] && rm -rf -- "$f" 2>/dev/null',
    '    done',
    '    return 0',
    '  fi',
    '  exec 9>&-',
    '  return 1',
    '}',
    'lock_give() {',
    '  [ -n "$ASK_TOKEN" ] && exec 9>&-',
    '  ASK_TOKEN=',
    '  return 0',
    '}',
    'lock_free() { lock_take || return 1; lock_give; }',
    'ask_stop() {',
    // a signal between `&` and ASK_PID=$! (r1b m3): the started ask is this shell's last job
    '  [ -z "$ASK_PID" ] && [ -n "$ASK_OUT" ] && ASK_PID=$(jobs -p 2>/dev/null | tail -1)',
    '  if [ -n "$ASK_PID" ]; then',
    '    kill -TERM "$ASK_PID" 2>/dev/null',
    '    local t0; t0=$(date +%s)',
    '    while kill -0 "$ASK_PID" 2>/dev/null && [ $(( $(date +%s) - t0 )) -lt "$GRACE" ]; do sleep 0.2; done',
    '    kill -0 "$ASK_PID" 2>/dev/null && kill -KILL "$ASK_PID" 2>/dev/null',
    '    wait "$ASK_PID" 2>/dev/null',
    '    ASK_PID=',
    '  fi',
    '}',
    'ask_cleanup() { ask_stop; [ -n "$ASK_OUT" ] && rm -f "$ASK_OUT"; ASK_OUT=; lock_give; }',
    "trap 'rc=$?; ask_cleanup; audit_forward $rc' EXIT",
    "trap 'exit 143' TERM; trap 'exit 130' INT; trap 'exit 129' HUP",
    'ask_json=',
    'ask_arbiter() {',
    '  ask_json=',
    '  lock_take || return 1',
    // A peer may have published between fresh_cache and lock_take. Hold through publication.
    '  if fresh_cache; then from_cache=1; resolved=$(head -1 "$CACHE"); lock_give; return 0; fi',
    '  ASK_OUT=$(mktemp 2>/dev/null) || { lock_give; return 1; }',
    '  "$REAL" hq lease status --json > "$ASK_OUT" 2>/dev/null &',
    '  ASK_PID=$!',
    '  local start; start=$(date +%s)',
    '  while kill -0 "$ASK_PID" 2>/dev/null; do',
    '    if [ $(( $(date +%s) - start )) -ge "$CAP" ]; then note "arbiter ask over $CAP s — stopped (HQ-LEASE-ASK-CAP)"; ask_stop; break; fi',
    '    sleep 0.2',
    '  done',
    '  [ -n "$ASK_PID" ] && { wait "$ASK_PID" 2>/dev/null; ASK_PID=; }',
    '  ask_json=$(tr -d \'\\n\' < "$ASK_OUT")',
    '  return 0',
    '}',
    'wait_flight() {',
    '  [ "$LOCK_KIND" = none ] && return 1',
    '  local t0; t0=$(date +%s)',
    '  until lock_free; do [ $(( $(date +%s) - t0 )) -le "$STALE" ] || return 1; sleep 0.2; done',
    '  [ -s "$CACHE" ] && [ "$(mtime_of "$CACHE" 2>/dev/null || printf 0)" -ge "$t0" ]',
    '}',
    'resolved=',
    'resolve_hq() {',
    '  resolved= from_cache=',
    '  if [ -n "${ELANOUS_HQ_HOLDER:-}" ]; then resolved=$ELANOUS_HQ_HOLDER; return; fi',
    '  if fresh_cache; then from_cache=1; resolved=$(head -1 "$CACHE"); return; fi',
    '  local h',
    // A cached answer may predate the in-flight lookup (and a lease move).
    // Wait for the peer, then perform our own lookup rather than blessing stale data.
    '  local had_cache=',
    '  [ -s "$CACHE" ] && had_cache=1',
    '  if ! ask_arbiter; then',
    '    if [ "$LOCK_KIND" != none ]; then',
    '      if wait_flight && [ -z "$had_cache" ] && [ -z "$skip_cache" ]; then resolved=$(head -1 "$CACHE"); return; fi',
    '      skip_cache=1',
    '      ask_arbiter || true',
    '    fi',
    '  fi',
    '  [ -z "$from_cache" ] || return',
    '  if printf \'%s\' "$ask_json" | grep -q \'"ok": *true\'; then',
    '    h=$(printf \'%s\' "$ask_json" | sed -n \'s/.*"holder": *"\\([A-Za-z0-9._-]*\\)".*/\\1/p\')',
    '    if [ -n "$h" ] && printf \'%s\' "$ask_json" | grep -q \'"expired": *false\'; then',
    '      printf \'%s\\n\' "$h" > "$CACHE.tmp.$$" 2>/dev/null && mv -f "$CACHE.tmp.$$" "$CACHE" 2>/dev/null',
    '      g=$(printf \'%s\' "$ask_json" | sed -n \'s/.*"hqGateUrl": *"\\(https\\{0,1\\}:\\/\\/[^"]*\\)".*/\\1/p\' | sed \'s:/*$::\')',
    '      if [ -n "$g" ]; then',
    '        printf \'%s\\n\' "$g" > "$GATE_CACHE.tmp.$$" 2>/dev/null && mv -f "$GATE_CACHE.tmp.$$" "$GATE_CACHE" 2>/dev/null',
    '      else',
    '        rm -f "$GATE_CACHE" 2>/dev/null',
    '      fi',
    '      resolved=$h',
    '    fi',
    '    ask_cleanup; return',
    '  fi',
    '  ask_cleanup',
    // keep «else printf '%s' <maker>; fi» verbatim — hq-mail-client wrapperFacts reads the maker from it
    `  resolved=$(if [ -s "$CACHE" ]; then head -1 "$CACHE"; else printf '%s' ${hqSsh}; fi)`,
    '}',
    ...gridSshWrapperControlLines(),
    ...hostGateLines(),
    ...hqGateLines(opts.gateDomain ?? ''),
    'followed=',
    'while :; do',
    '  resolve_hq; hq=$resolved',
    '  if [ -n "$hq" ]; then',
    '    [ -n "${ELANOUS_HQ_WRAPPER_TRACE:-}" ] && note "→ HQ $hq"',
    '    snapshot= limited= via_ssh=',
    '    if [ -n "$read_kind" ] || [ "$1 $2" = "work hq-tool" ]; then',
    '        if [ "$read_kind" != msg-list ] || [ -n "$GATE_DOMAIN${ELANOUS_HQ_GATE_URL:-}" ] || [ -s "$GATE_CACHE" ]; then limited=1; fi',
    '        umask 077; host_prepare || exit 255',
    '        case "$1 $2 $3" in',
    '          "work hq-tool account-pace"|"work hq-tool llm-state")',
    '            snapshot="$pool/$3"; host_lock "$snapshot.lock" || exit 255',
    '            if snapshot_hit "$read_ttl"; then transport=cache; cat "$snapshot"; exit 0; fi',
    '            if snapshot_hit "$stale_ttl" && [ -e "$snapshot.failed" ] && [ "$(age_of "$snapshot.failed")" -lt "$read_ttl" ]; then transport=stale; cat "$snapshot"; exit 0; fi ;;',
    '        esac',
    '    fi',
    '    gate_last=',
    '    if gate_try "$hq" "$@"; then transport=$gate_transport; [ -z "$via_ssh" ] || transport=ssh-gate; exit "$gate_rc"; fi',
    // A concurrent lease lookup may have replaced our cached holder during the denied request.
    // Follow that publication once. Never reissue an ambiguous timeout or override a pinned endpoint.
    '    if [ "$gate_last" = 403 ] && [ -z "$followed" ] && [ -n "$from_cache" ] && [ -z "${ELANOUS_HQ_GATE_URL:-}" ] && [ ! -s "$GATE_CACHE" ] && fresh_cache; then',
    '      current=$(head -1 "$CACHE")',
    `      if [ "$current" != "$hq" ] && [[ "$current" =~ ${HOST.source} ]]; then`,
    '        lock_give; followed=1; continue',
    '      fi',
    '    fi',
    '    if [ "$gate_last" = 403 ] && [ "$1 $2" = "work hq-tool" ] && [ -n "$GATE_DOMAIN" ] && [ -z "${ELANOUS_HQ_GATE_URL:-}" ] && [ ! -s "$GATE_CACHE" ]; then',
    '      [ -n "${ELANOUS_HQ_WRAPPER_TRACE:-}" ] && note "HQ domain gate selected without a pinned or cached URL"',
    '    fi',
    // An authorization denial must not be bypassed through a different transport.
    '    if [ "$gate_last" = 403 ]; then transport=denied; note "HQ gate denied the request"; exit 255; fi',
    // Only these read-only tools may recover from an explicit 503; ambiguous writes never retry.
    '    if [ "$1 $2" = "work hq-tool" ]; then',
    '      case "$gate_last:$3" in 503:account-pace|503:llm-state|503:msg_list) ;; *) transport=unreachable; note "HQ REST gate unavailable; request may not have completed"; exit 255 ;; esac',
    '    fi',
    '    if [ -n "$snapshot" ]; then',
    '      if snapshot_hit "$stale_ttl"; then touch "$snapshot.failed"; transport=stale; cat "$snapshot"; exit 0; fi',
    '    fi',
    '    if [ -n "$limited" ] && ! (reserve_cli); then transport=limited; note "HQ CLI fallback rate limited"; exit 255; fi',
    `    run_ssh() { ssh "\${ssh_mux[@]}" -o BatchMode=yes -o ConnectTimeout=8 "$hq" "if [ -e \\"\\$HOME/.elanous/hq/WRITE-FREEZE\\" ]; then echo 'HQ write freeze' >&2; exit 75; fi; mkdir -p ${hqSeatsRoot}/$SEAT && cd ${hqSeatsRoot}/$SEAT && ELANOUS_TRACK=$SEAT ELANOUS_HAND_MODEL=$hand_model_q ELANOUS_REMOTE_HOST=\\$(hostname -s) ~/.local/share/elanous/bin/eln $q"; }`,
    '    transport=ssh; mark_fallback',
    '    if [ -n "$snapshot" ]; then',
    '      run_ssh > "$snapshot.$$"; rc=$?; cat "$snapshot.$$"',
    '      if [ "$rc" = 0 ]; then snapshot_store "$snapshot.$$"; fi',
    '      rm -f "$snapshot.$$"; (exit "$rc")',
    '    elif [ -n "$body_file" ] && [ "$body_file" != - ]; then',
    '      if [ ! -r "$body_file" ] || [ ! -f "$body_file" ]; then note "Cannot read message body file"; exit 1; fi',
    '      run_ssh < "$body_file"',
    '    else',
    '      run_ssh',
    '    fi',
    '    rc=$?',
    '    [ "$rc" -ne 255 ] && [ "$rc" -ne 75 ] && exit "$rc"',
    '    lock_give',
    '    why="HQ $hq $([ "$rc" -eq 75 ] && echo \'write freeze\' || echo \'ssh down\')"',
    '  else',
    "    why='no lease holder (HQ moving)'",
    '  fi',
    '  skip_cache=1',
    '  if [ "$(date +%s)" -ge "$deadline" ]; then',
    '    note "HQ not reached ($why · connect to host skipped) — nothing ran, nothing written on this host · HQ may be moving · run the same command again in a few minutes"',
    '    exit 255',
    '  fi',
    '  note "waiting for HQ ($why) — re-resolving in 10 s"',
    '  sleep 10',
    'done',
    '',
  ].join('\n');
  const normalized = script.replace(/^SEAT=.*$/m, 'SEAT=PLACEHOLDER');
  const rev = createHash('sha256').update(normalized).digest('hex').slice(0, 12);
  return script.replace('\n', '\n# hq-wrapper-rev: ' + rev + '\n');
}

/** The tab command: PATH=<seat folder>/.hq-bin first, then the installed eln · the seat fixed (not read from $PWD). Pure.
 *  CLOUD-VM-HAND-READY: Linux VMs launch with `/bin/bash -lc` and optional provider/model env exports. */
export function remoteHandCommand(
  seat: string,
  dir: string,
  opts: { readonly platform?: RemoteHandPlatform; readonly provider?: string; readonly model?: string } = {},
): string[] {
  if (!SEAT.test(seat)) throw new Error(`remote hand: invalid seat ${seat}`);
  if (/[\s'"$`\\]/.test(dir)) throw new Error(`remote hand: unsafe seat path ${dir}`);
  const shell = opts.platform === 'linux' ? '/bin/bash' : '/bin/zsh';
  const extraExports: string[] = [];
  if (opts.provider) {
    if (!/^[a-z0-9._:-]+$/i.test(opts.provider)) throw new Error(`remote hand: invalid provider ${opts.provider}`);
    extraExports.push(`ELANOUS_PROVIDER=${opts.provider}`);
  }
  if (opts.model) {
    if (!/^[a-z0-9._:/-]+$/i.test(opts.model)) throw new Error(`remote hand: invalid model ${opts.model}`);
    extraExports.push(`ELANOUS_MODEL=${opts.model}`);
  }
  const suffix = extraExports.length ? ` ${extraExports.join(' ')}` : '';
  // ELANOUS_HQ_ELN = the same wrapper for the TUI's in-process idle knock (REMOTE-HAND-KNOCK-HQ · tui/seat-work-pull): without
  // it the knock walked this host's empty board and the hand never took a first turn on HQ.
  // BRAIN-SUPPLIER-BYPASS (대표 12-18 18:2x): the env exports above are read by attribution only — the eln LLM config never reads
  // ELANOUS_PROVIDER/ELANOUS_MODEL, so a remote hand ran the remote host's own default (codex terra on msb1/minim5). The supplied
  // brain rides the eln argv (the same `--provider … --model …` form as seat-open seatLaunchCommand).
  const brain = opts.provider ? ` --provider ${opts.provider}${opts.model ? ` --model ${opts.model}` : ''}` : '';
  return [shell, '-lc', `export PATH=${dir}/.hq-bin:$HOME/.local/share/elanous/bin:$PATH ELANOUS_TRACK=${seat} ELANOUS_HQ_ELN=${dir}/.hq-bin/eln${suffix}; exec eln${brain}`];
}

/** Probe a remote host's OS platform and `$HOME` so Linux VMs never receive a macOS `/Users/...` path. */
export function probeRemoteHostLayout(
  host: string,
  deps: RemoteHandDeps = { run: liveRun },
  timeoutMs = 15_000,
): { readonly platform: RemoteHandPlatform; readonly home: string; readonly remoteSeatsRoot: string } {
  if (!HOST.test(host)) throw new Error(`remote hand: invalid host ${host}`);
  const res = deps.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'uname -s && printf "%s\\n" "$HOME"'], undefined, timeoutMs);
  if (res.status !== 0) {
    throw new Error(`remote hand ${host}: layout probe failed (ssh exit ${res.status}: ${res.stderr.trim().slice(0, 100)})`);
  }
  const lines = res.stdout.trim().split('\n').map(l => l.trim()).filter(Boolean);
  const osRaw = (lines[0] ?? '').toLowerCase();
  const home = lines[1] ?? '';
  if (!home.startsWith('/') || /[\s'"$`\\]/.test(home)) {
    throw new Error(`remote hand ${host}: unsafe remote HOME ${home}`);
  }
  const platform: RemoteHandPlatform = osRaw.includes('linux') ? 'linux' : 'darwin';
  return { platform, home, remoteSeatsRoot: `${home}/${HQ_DIR_NAME}/seats` };
}

/** Registry target of a remote pane: `els:<ws/tab/pane>` without the host prefix (the remote els server's own address). Pure. */
export function remoteTargetOf(address: string, host: string): string {
  const local = address.startsWith(`${host}:`) ? address.slice(host.length + 1) : address;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(local)) throw new Error(`remote hand: unexpected pane address ${address}`);
  return `els:${local}`;
}

export interface RemoteHandDeps {
  /** Run argv, stdin optional → {status, stdout, stderr}. */
  run(argv: readonly string[], stdin?: string, timeoutMs?: number): { status: number | null; stdout: string; stderr: string };
  /** HQ-QUERY-GATE: the tailnet domain the wrapper reaches the HQ nexus at; undefined = no gate (ssh only). */
  gateDomain?: () => string | undefined;
}

/** HQ-QUERY-GATE — the tailnet domain of this HQ's nexus: `hq.tailnetDomain` (user config · the lease health probe's own
 *  setting) else the MagicDNS suffix of `tailscale status --json`. Unreadable = undefined (the wrapper keeps ssh only). */
export function liveGateDomain(): string | undefined {
  try {
    const { getUserConfig } = require('../../user-config/reader.js') as typeof import('../../user-config/reader.js');
    const pinned = (getUserConfig().hq as { tailnetDomain?: string } | undefined)?.tailnetDomain?.trim();
    if (pinned) return GATE_DOMAIN.test(pinned) ? pinned : undefined;
  } catch { /* fall through to tailscale */ }
  for (const bin of ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']) {
    const r = spawnTailnetStatus({ binary: bin });
    if (r.status !== 0) continue;
    try {
      const d = (JSON.parse(r.stdout || '{}') as { MagicDNSSuffix?: string }).MagicDNSSuffix?.replace(/\.$/, '');
      if (d && GATE_DOMAIN.test(d)) return d;
    } catch { /* next */ }
  }
  return undefined;
}

const liveRun: RemoteHandDeps['run'] = (argv, stdin, timeoutMs = 30_000) => {
  const r = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', timeout: timeoutMs, ...(stdin !== undefined ? { input: stdin } : {}) });
  return { status: r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
};

/**
 * Open one remote hand: seat folder ⊕ wrapper on the host (ssh) → `els new --host` in the home workspace → {address}. The
 * seat folder path is the same on both hosts and on HQ (one user, one layout: <seatsRoot>/<SEAT>). Throws with the failing step.
 */
export function openRemoteHand(
  input: {
    seat: string;
    host: string;
    ws: string;
    seatsRoot: string;
    hqSsh: string;
    elsBin: string;
    timeoutSec: number;
    /** CLOUD-VM-HAND-READY: target host platform & remote seats root (Linux VMs use `/home/<user>/...`, never macOS `/Users/...`). */
    platform?: RemoteHandPlatform;
    remoteSeatsRoot?: string;
    autoDetectRemote?: boolean;
    provider?: string;
    model?: string;
    /** HQ-QUERY-GATE: the HQ nexus's tailnet domain (`<hq>.<domain>:31415/hq/q`) · null = no gate · absent = deps.gateDomain. */
    gateDomain?: string | null;
  },
  deps: RemoteHandDeps = { run: liveRun, gateDomain: liveGateDomain },
): { address: string; pane: string } {
  if (!SEAT.test(input.seat)) throw new Error(`remote hand: invalid seat ${input.seat}`);
  if (!HOST.test(input.host)) throw new Error(`remote hand: invalid host ${input.host}`);
  let platform = input.platform;
  let remoteSeatsRoot = input.remoteSeatsRoot;
  if (input.autoDetectRemote && (!platform || !remoteSeatsRoot)) {
    const probed = probeRemoteHostLayout(input.host, deps, input.timeoutSec * 1000);
    platform ??= probed.platform;
    remoteSeatsRoot ??= probed.remoteSeatsRoot;
  }
  const effectiveRemoteSeatsRoot = remoteSeatsRoot ?? input.seatsRoot;
  if (platform === 'linux' && effectiveRemoteSeatsRoot.startsWith('/Users/')) {
    throw new Error(`remote hand ${input.seat}@${input.host}: macOS path ${effectiveRemoteSeatsRoot} refused on linux host`);
  }
  // HQ-QUERY-GATE — the tailnet domain of the HQ nexus for the wrapper's read path (null = none · unreadable = none: ssh only).
  let gateDomain: string | undefined;
  try { gateDomain = input.gateDomain === null ? undefined : (input.gateDomain ?? deps.gateDomain?.()); } catch { gateDomain = undefined; }
  const dir = `${effectiveRemoteSeatsRoot}/${input.seat}`;
  if (/[\s'"$`\\]/.test(dir)) throw new Error(`remote hand: unsafe seat path ${dir}`);
  const remoteRoot = effectiveRemoteSeatsRoot.replace(/\/seats\/?$/, '');
  // HAND-WORKSPACE: the hand folders come from the one kit (the host's installed CLI).
  const ensureHand = remoteEnsureCommand(input.seat, remoteRoot, 'remote');
  const prep = deps.run(['ssh', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', input.host,
    `mkdir -p '${dir}/.hq-bin' && ${ensureHand} && cat > '${dir}/.hq-bin/eln' && chmod +x '${dir}/.hq-bin/eln' && cp '${dir}/.hq-bin/eln' '${dir}/.hq-bin/elanous'`],
  remoteHandWrapper(input.hqSsh, input.seat, input.seatsRoot, { platform, ...(gateDomain ? { gateDomain } : {}) }), input.timeoutSec * 1000);
  if (prep.status !== 0) throw new Error(`remote hand ${input.seat}@${input.host}: seat folder (ssh exit ${prep.status}: ${prep.stderr.trim().slice(0, 100)})`);
  const made = deps.run(
    [
      input.elsBin, 'new', '--host', input.host, '--ws', input.ws, '--cwd', dir, '--title', input.seat, '--',
      ...remoteHandCommand(input.seat, dir, { platform, provider: input.provider, model: input.model }),
    ],
    undefined,
    input.timeoutSec * 1000,
  );
  if (made.status !== 0) throw new Error(`remote hand ${input.seat}@${input.host}: els new exit ${made.status}: ${(made.stderr || made.stdout).trim().slice(0, 100)}`);
  let out: { address?: unknown; pane?: unknown };
  try { out = JSON.parse(made.stdout.trim().split('\n').pop() ?? '') as typeof out; } catch { throw new Error(`remote hand ${input.seat}@${input.host}: els new answer unreadable`); }
  if (typeof out.address !== 'string' || typeof out.pane !== 'string') throw new Error(`remote hand ${input.seat}@${input.host}: els new gave no pane`);
  return { address: out.address, pane: out.pane };
}
