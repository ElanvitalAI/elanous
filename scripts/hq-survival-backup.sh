#!/bin/bash
# HQ-MOVE-TOOLING-FIXES — portable HQ survival backup & standby mirror sync script.
# Fixes from 12-01 rehearsal:
#   1. `full` runs t2 FIRST (updating graph-trigger-registry.db & standby tools) and THEN t1 with
#      FORCE_APPLY_MIRROR=1 so the mirror's trigger registry row count always equals HQ (never 1 cycle stale).
#   2. Safe standby trigger tools sync (seat-state tools) is included in mirror sync while strictly excluding
#      HQ-only / destructive scripts (hq-survival-backup.sh, rail-*, cloud-golden-image*, image-bake*) and secrets.
#   3. Fully parameterized via env (HQ_BACKUP_SRC, HQ_BACKUP_HQ, HQ_BACKUP_PEER, HQ_BACKUP_STANDBY_ROOT,
#      HQ_BACKUP_MIRROR, HQ_BACKUP_WORK, HQ_BACKUP_LOCAL_MODE) so it works identically in production and test universes.
set -u

CMD="${1:-}"
shift || true
EVENT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --event) EVENT="${2:-manual}"; shift 2 ;;
    *) shift ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ "$CMD" = t1 ] && [ "${HQ_BACKUP_SUPERVISED:-0}" != 1 ]; then
  exec bun "$SCRIPT_DIR/hq-mirror-recovery.ts" --copy "$EVENT"
fi
GRAPH_RESOLVER="${HQ_BACKUP_GRAPH_RESOLVER:-$SCRIPT_DIR/hq-survival-backup-graph.ts}"
GRAPH_FILE="${HQ_BACKUP_GRAPH_FILE:-}"

SRC="${HQ_BACKUP_SRC:-$HOME/.elanous}"
HQ="${HQ_BACKUP_HQ:-$HOME/elanous-hq}"
LOCAL_MODE="${HQ_BACKUP_LOCAL_MODE:-0}"
# Remote commands and rsync start in the standby user's home, not HQ's home.
if [ "$LOCAL_MODE" = "1" ]; then
  RROOT="${HQ_BACKUP_STANDBY_ROOT:-$HOME/elanous-hq-standby}"
  MIRROR="${HQ_BACKUP_MIRROR:-$HOME/.elanous-hqstate-mirror}"
else
  RROOT="${HQ_BACKUP_STANDBY_ROOT:-elanous-hq-standby}"
  MIRROR="${HQ_BACKUP_MIRROR:-.elanous-hqstate-mirror}"
fi
WORK="${HQ_BACKUP_WORK:-$HOME/.elanous-hq-survival-stage}"
STATE="$WORK/state"
LEDGER="${HQ_BACKUP_LEDGER:-$WORK/LEDGER.tsv}"
TARGETS_FILE="${HQ_BACKUP_FINGERPRINT_TARGETS:-$WORK/fingerprint-targets.txt}"
FORCE_APPLY_MIRROR="${HQ_FORCE_APPLY_MIRROR:-0}"

GRAPH_PEER=""
T1_SQLITE=""
T1_PATHS=""
T2_SQLITE=""
T2_PATHS=""
GRAPH_PRUNE_SEGMENTS=""

resolve_graph_targets() {
  local graph_out gkey gval
  if [ -n "$GRAPH_FILE" ]; then
    graph_out=$(bun "$GRAPH_RESOLVER" --format tsv --src "$SRC" --graph "$GRAPH_FILE") || return 1
  else
    graph_out=$(bun "$GRAPH_RESOLVER" --format tsv --src "$SRC") || return 1
  fi
  while IFS=$'\t' read -r gkey gval; do
    case "$gkey" in
      PEER) GRAPH_PEER="$gval" ;;
      T1_SQLITE) T1_SQLITE="$gval" ;;
      T1_PATHS) T1_PATHS="$gval" ;;
      T2_SQLITE) T2_SQLITE="$gval" ;;
      T2_PATHS) T2_PATHS="$gval" ;;
      PRUNE_SEGMENTS) GRAPH_PRUNE_SEGMENTS="$gval" ;;
    esac
  done <<< "$graph_out"
}

if ! command -v bun >/dev/null 2>&1; then
  echo "Bun is required to resolve backup targets and provides the SQLite fallback when sqlite3 is unavailable." >&2
  exit 1
fi
resolve_graph_targets || {
  echo "failed to resolve backup targets from guardian graph resolver: $GRAPH_RESOLVER" >&2
  exit 1
}
PEER="${HQ_BACKUP_PEER:-$(cat "$STATE/mirror.peer" 2>/dev/null)}"
PEER="${PEER:-$GRAPH_PEER}"

PRUNE_EX=()
for _seg in $GRAPH_PRUNE_SEGMENTS; do
  PRUNE_EX+=(--exclude="$_seg" --exclude="*/$_seg")
done
SECRET_EX=(
  --exclude='/config.json*' --exclude='/config.redacted.json*'
  --exclude='auth.json*' --exclude='*token*' --exclude='*secret*' --exclude='*credential*' --exclude='*password*'
  --exclude='*.key' --exclude='*.pem' --exclude='*.p8' --exclude='*.env' --exclude='acp-token*'
  --exclude='*.sock' --exclude='*-wal' --exclude='*-shm' --exclude='*.lock' --exclude='*.db' --exclude='*.sqlite'
)
STANDBY_TOOL_EX=(
  --exclude='hq-survival-backup.sh'
  --exclude='rail-*'
  --exclude='cloud-golden-image*'
  --exclude='image-bake*'
  --exclude='auth.json*' --exclude='*token*' --exclude='*secret*' --exclude='*credential*' --exclude='*password*'
  --exclude='*.key' --exclude='*.pem' --exclude='*.env' --exclude='*.log'
)

TS="${HQ_BACKUP_TAG:-$(TZ=Asia/Seoul date +%Y%m%d-%H%M%S)-$$}"
NOW=$(date +%s)
T0=$NOW
# One writer across scheduled and recovery copies; a killed copier leaves resumable data.
if [[ "$CMD" =~ ^(t1|t2|full)$ ]]; then
  mkdir -p "$STATE"
  if ! mkdir "$STATE/copy.lock" 2>/dev/null; then
    owner=$(cat "$STATE/copy.lock/pid" 2>/dev/null)
    [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null || exit 75
    rm -rf "$STATE/copy.lock"
    mkdir "$STATE/copy.lock" 2>/dev/null || exit 75
  fi
  echo $$ > "$STATE/copy.lock/pid"
  trap 'rm -rf "$STATE/copy.lock"' EXIT
fi
read -r COPY_NICE COPY_IDLE < <(bun "$SCRIPT_DIR/hq-mirror-recovery.ts")
rsync() {
  local priority=()
  command -v nice >/dev/null && priority+=(nice -n "$COPY_NICE")
  command -v ionice >/dev/null && priority+=(ionice -c 3)
  "${priority[@]}" "$(type -P rsync)" --partial --timeout="$COPY_IDLE" "$@"
}
SSH="ssh -o BatchMode=yes -o ConnectTimeout=10"
mkdir -p "$(dirname "$LEDGER")" "$WORK" "$STATE"
[ -f "$LEDGER" ] || printf 'ts\tcmd\tmode\tresult\tseconds\tdbs_ok\tdetail\n' > "$LEDGER"

ledger() {
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$TS" "$CMD" "$1" "$2" "$(( $(date +%s) - T0 ))" "$3" "$4" >> "$LEDGER"
}
getst() { cat "$STATE/$1" 2>/dev/null || echo "${2:-}"; }
setst() { printf '%s\n' "$2" > "$STATE/$1"; }

# The SSH mirror check receives these same functions on stdin.
bun_sqlite() {
  if ! command -v bun >/dev/null 2>&1; then
    echo "SQLite backup requires sqlite3 or Bun with bun:sqlite." >&2
    return 1
  fi
  if ! bun -e '
    import { Database } from "bun:sqlite";
    const [file, out] = process.argv.slice(1);
    const db = new Database(file, { readonly: true });
    try {
      db.exec("PRAGMA busy_timeout=20000");
      if (out) db.query("VACUUM INTO ?").run(out);
      else if (!db.query("PRAGMA quick_check").values().every(([value]) => value === "ok")) {
        throw new Error("SQLite quick_check failed");
      }
    } finally {
      db.close();
    }
  ' -- "$@"; then
    echo "sqlite3 unavailable and bun:sqlite failed for $1." >&2
    return 1
  fi
}

sqlite_quick_check() {
  if command -v sqlite3 >/dev/null 2>&1; then
    [ "$(sqlite3 "file:$1?mode=ro" 'pragma quick_check' 2>&1 | head -1)" = "ok" ]
  else
    bun_sqlite "$1"
  fi
}

sqlite_snap() {
  local rel="$1" out_root="$2"
  local out="$out_root/elanous/$rel"
  [ -f "$SRC/$rel" ] || return 0
  mkdir -p "$(dirname "$out")" || return 1
  if ! command -v sqlite3 >/dev/null 2>&1; then
    bun_sqlite "$SRC/$rel" "$out" && return 0
    rm -f "$out"
    return 1
  fi
  { sqlite3 -batch -cmd ".timeout 20000" "$SRC/$rel" ".backup '$out'" \
    || { rm -f "$out" && sqlite3 -batch -cmd ".timeout 20000" "$SRC/$rel" "VACUUM INTO '$out'"; }; } \
    && sqlite3 -batch "$out" "pragma journal_mode=DELETE;" >/dev/null
}

stage_files() {
  local paths="$1" out_root="$2" out_abs
  out_abs="$(cd "$out_root" && pwd)" || return 1
  (
    cd "$SRC" || exit 1
    for p in $paths; do
      if [ -e "$p" ]; then printf '%s\n' "$p" || exit 1; fi
    done
  ) > "$out_abs/.paths" || return 1
  [ -s "$out_abs/.paths" ] || return 0
  (cd "$SRC" && rsync -a --relative ${PRUNE_EX[@]+"${PRUNE_EX[@]}"} "${SECRET_EX[@]}" $(cat "$out_abs/.paths") "$out_abs/elanous/") 2>>"$out_abs/.err"
  local rc=$?
  [ "$rc" -ne 24 ] || rc=0 # a live file (lock, queue row) vanished during the copy; the rest is whole
  return "$rc"
}

stage_redacted_config() {
  local source="$SRC/config.json"
  [ -e "$source" ] || [ -L "$source" ] || return 0
  # Only elanous/ enters the mirror. The encrypted restore set travels with the tier archive.
  if [ "${2:-}" = "vault" ] && command -v age >/dev/null 2>&1; then
    bun "$SCRIPT_DIR/hq-config-redacted.ts" "$source" --out "$1/elanous/config.redacted.json" \
      --vault-out "$1/config-secrets.json.age" "$SRC/backup-key/hq-backup.age.pub"
  else
    bun "$SCRIPT_DIR/hq-config-redacted.ts" "$source" --out "$1/elanous/config.redacted.json"
  fi
}

hash_stage() (
  set -o pipefail
  local checksum=shasum
  if command -v sha1sum >/dev/null 2>&1; then checksum=sha1sum; fi
  cd "$1" || return 1
  { find elanous -type f -print0 || exit 1
    if [ -f config-secrets.json.age ]; then printf '%s\0' config-secrets.json.age; fi
  } | LC_ALL=C sort -z | xargs -0 -r "$checksum" | "$checksum" | cut -c1-16
)

stage_standby_tools() {
  local out_root="$1"
  [ -d "$HQ/seat-state" ] || return 0
  mkdir -p "$out_root/seat-state"
  (cd "$HQ/seat-state" && find . -maxdepth 3 -type f \( -path '*/tools/*' -o -name '*.py' -o -name '*.sh' -o -name '*.ts' \) -size -5M 2>/dev/null) \
    | sed 's|^\./||' \
    | grep -v -E '(^|/)hq-survival-backup\.sh$|(^|/)rail-|(^|/)cloud-golden-image|(^|/)image-bake|token|secret|credential|password|auth\.json|\.key$|\.pem$|\.env$|\.log$|node_modules/|\.git/' \
    > "$out_root/.standby-tools" || true
  [ -s "$out_root/.standby-tools" ] || return 0
  rsync -a "${STANDBY_TOOL_EX[@]}" --files-from="$out_root/.standby-tools" "$HQ/seat-state/" "$out_root/seat-state/" 2>>"$out_root/.err"
}

push_tier_local() {
  local tier="$1" stage="$2"
  mkdir -p "$RROOT/$tier/.incoming" || return 1
  rsync -a --delete --exclude='.paths' --exclude='.err' --exclude='.standby-tools' "$stage/" "$RROOT/$tier/.incoming/" || return 1
  mv "$RROOT/$tier/.incoming" "$RROOT/$tier/$TS" || return 1
  (cd "$RROOT/$tier" && ln -sfn "$TS" latest && ln -sfn "$tier/$TS" "../latest-$tier")
}

remote_quote() {
  local escaped_quote="'\\''"
  printf "'%s'" "${1//\'/$escaped_quote}"
}

push_tier_remote() {
  local tier="$1" stage="$2" prev ld="" remote_tier remote_dest
  [ -n "$PEER" ] || { echo "HQ_BACKUP_PEER is required when HQ_BACKUP_LOCAL_MODE=0" >&2; return 1; }
  remote_tier=$(remote_quote "$RROOT/$tier")
  remote_dest=$(remote_quote "$RROOT/$tier/.incoming/")
  prev=$($SSH "$PEER" "mkdir -p -- $remote_tier && (readlink $remote_tier/latest 2>/dev/null || :)") || return 1
  [ -n "$prev" ] && ld="--link-dest=../$prev"
  # Quote for the peer's shell and disable newer rsync's additional escaping.
  RSYNC_OLD_ARGS=1 rsync -a --delete --rsync-path="nice -n $COPY_NICE sh -c 'if command -v ionice >/dev/null; then exec ionice -c 3 rsync \"\$@\"; else exec rsync \"\$@\"; fi' sh" -e "$SSH" $ld --exclude='.paths' --exclude='.err' --exclude='.standby-tools' "$stage/" "$PEER:$remote_dest" 2>>"$stage/.err" || return 1
  $SSH "$PEER" "cd -- $remote_tier && mv .incoming $(remote_quote "$TS") && ln -sfn -- $(remote_quote "$TS") latest && ln -sfn -- $(remote_quote "$tier/$TS") '../latest-$tier'"
}

apply_mirror_body() {
  local tag="$1" base_root="$2" mirror_dir="$3" standby_seat_state="${4:-}"
  local next_dir="${mirror_dir}.incoming"
  mkdir -p "$next_dir"
  # Skip symlinks entirely: the promotion mirror must contain only real files and directories.
  if [ -d "$base_root/t2/latest/elanous" ]; then
    rsync -a --no-links "$base_root/t2/latest/elanous/" "$next_dir/" || return 1
  fi
  if [ -d "$base_root/t1/latest/elanous" ]; then
    rsync -a --no-links "$base_root/t1/latest/elanous/" "$next_dir/" || return 1
  fi
  # An interrupted generation may contain files since removed from both source tiers.
  while IFS= read -r -d '' stale; do
    rel="${stale#"$next_dir/"}"
    [ -f "$base_root/t1/latest/elanous/$rel" ] || [ -f "$base_root/t2/latest/elanous/$rel" ] || rm -f "$stale"
  done < <(find "$next_dir" -type f -print0)
  if command -v zstd >/dev/null 2>&1; then
    find "$next_dir" -name '*.zst' -exec zstd -d -q -f --rm {} \;
  fi
  local ok=0 n=0 f
  for f in $(cd "$next_dir" && find . \( -name '*.db' -o -name '*.sqlite' \) | sort); do
    n=$((n + 1))
    if sqlite_quick_check "$next_dir/$f"; then
      ok=$((ok + 1))
    else
      echo "damaged database: $f" >&2
    fi
  done
  if [ "$ok" -eq "$n" ]; then
    if [ -d "$base_root/t2/latest/seat-state" ]; then
      mkdir -p "$next_dir/seat-state-tools"
      rsync -a --no-links "${STANDBY_TOOL_EX[@]}" "$base_root/t2/latest/seat-state/" "$next_dir/seat-state-tools/" || return 1
      if [ -n "$standby_seat_state" ]; then
        mkdir -p "$standby_seat_state"
        rsync -a --backup --suffix=.pre-hqmove "${STANDBY_TOOL_EX[@]}" "$base_root/t2/latest/seat-state/" "$standby_seat_state/"
      fi
    fi
    if [ -d "$mirror_dir" ]; then mv "$mirror_dir" "${mirror_dir}.old-${tag}" || return 1; fi
    printf '%s %s\n' "$(date +%s)" "$tag" > "$next_dir/.mirror-applied"
    mv "$next_dir" "$mirror_dir" || return 1
    # Keep the previous complete mirror; interrupted copies never replace it.
    echo "mirror=applied dbs=$ok/$n"
  else
    rm -rf "$next_dir"
    echo "mirror=REFUSED dbs=$ok/$n"
    return 1
  fi
}

apply_mirror() {
  if [ "$LOCAL_MODE" = "1" ]; then
    apply_mirror_body "$TS" "$RROOT" "$MIRROR" "${HQ_BACKUP_STANDBY_SEAT_STATE:-}"
  else
    [ -n "$PEER" ] || { echo "mirror=REFUSED(no-peer)"; return 1; }
    {
      declare -f bun_sqlite sqlite_quick_check rsync apply_mirror_body
      declare -p STANDBY_TOOL_EX COPY_NICE COPY_IDLE
      cat <<'AM'
set -eu
export PATH="$PATH:$HOME/.bun/bin:$HOME/.local/share/elanous/bin"
apply_mirror_body "$@"
AM
    } | $SSH "$PEER" "bash -s -- $(remote_quote "$TS") $(remote_quote "$RROOT") $(remote_quote "$MIRROR") $(remote_quote "${HQ_BACKUP_STANDBY_SEAT_STATE:-}")"
  fi
}

run_t2() {
  local st="$WORK/t2-$TS" f fail=0
  mkdir -p "$st/elanous"
  for f in $T2_SQLITE; do sqlite_snap "$f" "$st" || fail=$((fail + 1)); done
  stage_files "$T2_PATHS" "$st" || fail=$((fail + 1))
  stage_standby_tools "$st" || fail=$((fail + 1))
  if [ "$fail" -eq 0 ]; then
    if [ "$LOCAL_MODE" = "1" ]; then push_tier_local t2 "$st" || fail=$((fail + 1))
    else push_tier_remote t2 "$st" || fail=$((fail + 1)); fi
  fi
  local res="OK"
  [ "$fail" -eq 0 ] || res="FAIL"
  ledger t2 "$res" "-" "event=${EVENT:--} stage_fail=$fail"
  rm -rf "$st"
  echo "t2 $res"
  [ "$res" = "OK" ]
}

# MIRROR-RECOVERY-SAYS-WHY: 12-22 five recovery copies failed and left no reason, because rsync's message went with the stage folder.
# Runs one step of t1 and keeps the first that failed: its name, how long it took, what that step said and, for a remote step, the
# peer's load then. What an earlier step said is dropped first, so no step is blamed with another one's words.
step() {
  local name="$1" t0 said load="" heard="$WORK/step-$TS.err"
  shift
  t0=$(date +%s)
  rm -f "$st/.err"
  if "$@" 2> "$heard"; then cat "$heard" >&2; rm -f "$heard"; return 0; fi
  cat "$heard" >&2
  fail=$((fail + 1))
  if [ -z "$why" ]; then
    said=$(cat "$heard" "$st/.err" 2>/dev/null | tail -n 3 | tr '\n\t' '  ' | tail -c 300)
    [ "$name" != apply ] || said="$mir $said"
    case "$name" in push|apply) [ "$LOCAL_MODE" = "1" ] || load=" · peer $($SSH "$PEER" uptime 2>/dev/null | sed 's/.*load average/load average/' || true)" ;; esac
    [ -n "${said// /}" ] || said="no message"
    why="step=$name after $(( $(date +%s) - t0 ))s: $said$load"
    printf '%s\n' "$why" >&2
  fi
  rm -f "$heard"
  return 1
}
hash_step() { h=$(hash_stage "$st"); }
apply_step() { mir=$(apply_mirror); }

run_t1() {
  local st="$WORK/t1-$TS" f fail=0 h lasth mir="mirror=skipped" vault_note="" why=""
  mkdir -p "$st/elanous"
  for f in $T1_SQLITE; do step "snapshot:$f" sqlite_snap "$f" "$st"; done
  step stage stage_files "$T1_PATHS" "$st"
  if { [ -e "$SRC/config.json" ] || [ -L "$SRC/config.json" ]; } && ! command -v age >/dev/null 2>&1; then
    vault_note=" · vault bundle skipped: age missing"
  fi
  if ! step config-redaction stage_redacted_config "$st" vault; then
    ledger t1 FAIL "-" "event=${EVENT:--} config-redaction-failed · $why"
    rm -rf "$st"
    echo "t1 FAIL · config-redaction-failed"
    return 1
  fi
  # Include the ciphertext so a secret-only change cannot be skipped.
  if ! step hash hash_step; then
    ledger t1 FAIL "-" "event=${EVENT:--} hash-failed$vault_note · $why"
    rm -rf "$st"
    echo "t1 FAIL · hash-failed$vault_note"
    return 1
  fi
  lasth=$(getst t1.hash "")
  if [ "$h" = "$lasth" ] && [ "$fail" -eq 0 ] && [ "$FORCE_APPLY_MIRROR" != "1" ] && [ "$(getst mirror.peer)" = "$PEER" ]; then
    ledger t1 SAME-CONTENT "-" "event=${EVENT:--} hash=$h$vault_note"
    rm -rf "$st"
    echo "t1 SAME-CONTENT$vault_note"
    return 0
  fi
  if [ "$fail" -eq 0 ]; then
    if [ "$LOCAL_MODE" = "1" ]; then step push push_tier_local t1 "$st"
    else step push push_tier_remote t1 "$st"; fi
  fi
  if [ "$fail" -eq 0 ]; then step apply apply_step; fi
  local res="OK"
  [ "$fail" -eq 0 ] || res="FAIL"
  [ "$res" = "OK" ] && { setst t1.hash "$h"; setst mirror.peer "$PEER"; }
  ledger t1 "$res" "-" "event=${EVENT:--} hash=$h $mir$vault_note${why:+ · $why}"
  rm -rf "$st"
  echo "t1 $res · $mir$vault_note"
  [ "$res" = "OK" ]
}

print_targets() {
  printf 'peer=%s\n' "$PEER"
  printf 't1_sqlite=%s\n' "$T1_SQLITE"
  printf 't1_paths=%s\n' "$T1_PATHS"
  printf 't2_sqlite=%s\n' "$T2_SQLITE"
  printf 't2_paths=%s\n' "$T2_PATHS"
}

run_fingerprint() {
  local st="$WORK/fp-$TS" f fail=0 h="" count=0 elapsed=0 res="OK"
  mkdir -p "$st/elanous" "$(dirname "$TARGETS_FILE")" || return 1
  for f in $T1_SQLITE; do
    if ! sqlite_snap "$f" "$st"; then
      echo "fingerprint: SQLite snapshot failed: $f" >&2
      fail=$((fail + 1))
    fi
  done
  if ! stage_files "$T1_PATHS" "$st"; then
    echo "fingerprint: file staging failed" >&2
    if [ -s "$st/.err" ]; then cat "$st/.err" >&2; fi
    fail=$((fail + 1))
  fi
  stage_redacted_config "$st" || fail=$((fail + 1))
  if ! (set -o pipefail; cd "$st" && find elanous -type f | sed 's|^elanous/||' | LC_ALL=C sort) > "$TARGETS_FILE"; then
    echo "fingerprint: target listing failed" >&2
    fail=$((fail + 1))
  fi
  if ! h=$(hash_stage "$st"); then
    echo "fingerprint: checksum failed" >&2
    h=""
    fail=$((fail + 1))
  fi
  count=$(wc -l < "$TARGETS_FILE" | tr -d ' ')
  elapsed=$(( $(date +%s) - T0 ))
  [ "$fail" -eq 0 ] || res="FAIL"
  ledger fingerprint "$res" "-" "event=${EVENT:--} hash=$h files=$count seconds=$elapsed"
  rm -rf "$st"
  echo "fingerprint peer=$PEER hash=$h files=$count seconds=$elapsed"
  [ "$fail" -eq 0 ]
}

case "$CMD" in
  targets) print_targets ;;
  fingerprint) run_fingerprint ;;
  t1) run_t1 ;;
  t2) run_t2 ;;
  full)
    # HQ-MOVE-TOOLING-FIXES: run t2 FIRST so graph-trigger-registry.db & standby trigger tools are fresh
    # before t1 calls apply_mirror (and force apply_mirror even when t1 content hash is unchanged).
    EVENT="${EVENT:-full}"
    run_t2 || exit 1
    T0=$(date +%s)
    FORCE_APPLY_MIRROR=1 run_t1
    ;;
  *)
    echo "usage: $0 <targets|fingerprint|t1|t2|full> [--event <name>]" >&2
    exit 2
    ;;
esac
