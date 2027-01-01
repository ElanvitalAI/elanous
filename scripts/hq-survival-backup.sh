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
    --event) EVENT="${2-manual}"; shift 2 ;; # the lock wrapper hands an empty event on: a scheduled run stays one
    --upload) echo "$CMD --upload is not in this script: the encrypted daily archive is made by the script of its own trigger. Nothing was copied." >&2; exit 2 ;;
    *) shift ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ "$CMD" = t1 ] && [ "${HQ_BACKUP_SUPERVISED:-0}" != 1 ]; then
  exec bun "$SCRIPT_DIR/hq-mirror-recovery.ts" --copy "$EVENT"
fi
GRAPH_RESOLVER="${HQ_BACKUP_GRAPH_RESOLVER:-$SCRIPT_DIR/hq-survival-backup-graph.ts}"
GRAPH_FILE="${HQ_BACKUP_GRAPH_FILE:-}"

resolve_hq_layout_rel() {
  local id="$1" path
  if [ -f "$SCRIPT_DIR/../src/worker/host-layout.ts" ]; then
    path=$(cd "$SCRIPT_DIR/.." && bun -e 'import {hostPath} from "./src/worker/host-layout.ts"; console.log(hostPath("hq", {id: process.argv[1]}))' "$id") || return 1
  else
    path=$(eln host path hq --id "$id") || return 1
  fi
  case "$path" in '~/'*) printf '%s\n' "${path:2}" ;; *) echo 'HQ layout path unreadable' >&2; return 1 ;; esac
}

SRC="${HQ_BACKUP_SRC:-$HOME/.elanous}"
HQ="${HQ_BACKUP_HQ:-$HOME/elanous-hq}"
LOCAL_MODE="${HQ_BACKUP_LOCAL_MODE:-0}"
# Remote commands and rsync start in the standby user's home, not HQ's home.
STANDBY_REL="${HQ_BACKUP_STANDBY_REL:-$(resolve_hq_layout_rel standby)}" || exit 1
MIRROR_REL="${HQ_BACKUP_MIRROR_REL:-$(resolve_hq_layout_rel mirror)}" || exit 1
STAGE_REL="${HQ_BACKUP_STAGE_REL:-$(resolve_hq_layout_rel survival-stage)}" || exit 1
if [ "$LOCAL_MODE" = "1" ]; then
  RROOT="${HQ_BACKUP_STANDBY_ROOT:-$HOME/$STANDBY_REL}"
  MIRROR="${HQ_BACKUP_MIRROR:-$HOME/$MIRROR_REL}"
else
  RROOT="${HQ_BACKUP_STANDBY_ROOT:-$STANDBY_REL}"
  MIRROR="${HQ_BACKUP_MIRROR:-$MIRROR_REL}"
fi
WORK="${HQ_BACKUP_WORK:-$HOME/$STAGE_REL}"
STATE="$WORK/state"
TARGETS_FILE="${HQ_BACKUP_FINGERPRINT_TARGETS:-$WORK/fingerprint-targets.txt}"
FORCE_APPLY_MIRROR="${HQ_FORCE_APPLY_MIRROR:-0}"

GRAPH_PEER=""
T1_SQLITE=""
T1_PATHS=""
T2_SQLITE=""
T2_PATHS=""
GRAPH_PRUNE_SEGMENTS=""
T2_SUCCESS_LIMIT_SEC=""
T2_YIELDS=""
ASSISTANT_NOTES_OF=""
GRAPH_LEDGER=""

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
      T2_SUCCESS_LIMIT_SEC) T2_SUCCESS_LIMIT_SEC="$gval" ;;
      T2_YIELDS) T2_YIELDS="$gval" ;;
      ASSISTANT_NOTES_OF) ASSISTANT_NOTES_OF="$gval" ;;
      LEDGER) GRAPH_LEDGER="$gval" ;;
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
# The rows go where the readiness and the mirror watch read them. A run with a work folder of its own (a trial, a test) keeps its rows there.
LEDGER="${HQ_BACKUP_LEDGER:-}"
if [ -z "$LEDGER" ]; then
  if [ -n "${HQ_BACKUP_WORK:-}" ] || [ -z "$GRAPH_LEDGER" ]; then LEDGER="$WORK/LEDGER.tsv"; else LEDGER="$HQ/$GRAPH_LEDGER"; fi
fi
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
# The mirror and a promoted standby take only the tools of the seats; documents of the headquarters stay in the t2 snapshot.
STANDBY_TOOL_ONLY=(--prune-empty-dirs --include='*/' --include='/*/tools/**' --include='*.py' --include='*.sh' --include='*.ts' --exclude='*')

# Serialize recovery per tier. The legacy advisory lock remains held by t2/full
# so an older t2 cannot enter concurrently. New t1 uses its own advisory inode.
# Never unlink advisory files: flock(2) locks inodes, not pathnames.
# Pass the lock into bash for directory recovery: it remains held if Python dies.
# Bash closes its copies immediately afterward, before long-lived children such as SSH.
if [[ "$CMD" =~ ^(t1|t2|full)$ ]] && [ "${HQ_BACKUP_KERNEL_LOCKED:-0}" != 1 ]; then
  mkdir -p "$STATE" || exit 1
  exec python3 -c '
import errno, fcntl, os, signal, subprocess, sys, time
path, cmd, script, event = sys.argv[1:]
state = os.path.dirname(path)
waiting = os.path.join(state, "t2.waiting")
def mark_waiting():
    # Record that t2 is queued. Never touch the lock a running copy holds.
    # The next t1 owes one skipped turn; the one after that runs normally.
    fd = os.open(waiting, os.O_CREAT | os.O_WRONLY | os.O_TRUNC, 0o600)
    try:
        os.write(fd, (str(int(time.time())) + "\n").encode())
    finally:
        os.close(fd)
    open(os.path.join(state, "t1.skip"), "w").close()
def clear_waiting():
    try:
        os.unlink(waiting)
    except FileNotFoundError:
        pass
try:
    paths = ([path] if cmd == "t2" else
             [path + ".t1"] if cmd == "t1" else [path, path + ".t1"])
    fds = []
    noted_gap = False
    deadline = time.monotonic() + 600
    for lock_path in paths:
        fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
        fds.append(fd)
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as e:
                if e.errno not in (errno.EACCES, errno.EAGAIN):
                    raise
                if cmd != "t2":
                    sys.exit(75)
                mark_waiting()
                if not noted_gap:
                    noted_gap = True
                    gap = subprocess.call(["bash", script, "t2-gap", "--event", event])
                    if gap not in (0, 75):
                        sys.exit(gap)
                if time.monotonic() >= deadline:
                    print("copy lock wait timed out after 600 seconds", file=sys.stderr)
                    sys.exit(75)
                time.sleep(1)
    if cmd == "t2":
        clear_waiting()
    env = dict(os.environ, HQ_BACKUP_KERNEL_LOCKED="1", HQ_BACKUP_LOCK_FDS=" ".join(map(str, fds)))
    owed = os.path.join(state, "t1.skip")
    if cmd == "t1" and os.path.isfile(owed):
        # The next t1 after a queued t2 skips one turn. The one after runs normally.
        os.unlink(owed)
        print("t1 SKIP · t2 waiting")
        sys.exit(0)
    if cmd == "t1" and os.path.isdir(os.path.join(state, "copy.lock")):
        # Old versions also recover copy.lock under this legacy inode. Hold it
        # only for recovery, never for the small copy itself.
        legacy = os.open(path, os.O_CREAT | os.O_RDWR, 0o600)
        try:
            try:
                fcntl.flock(legacy, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as e:
                if e.errno not in (errno.EACCES, errno.EAGAIN):
                    raise
            else:
                recovery_fds = fds + [legacy]
                recovery_env = dict(env, HQ_BACKUP_RECOVER_ONLY="1", HQ_BACKUP_LOCK_FDS=" ".join(map(str, recovery_fds)))
                recovery = subprocess.call(["bash", script, cmd, "--event", event], env=recovery_env, pass_fds=tuple(recovery_fds))
                if recovery not in (0, 75):
                    sys.exit(recovery)
        finally:
            os.close(legacy)
    proc = subprocess.Popen(["bash", script, cmd, "--event", event], env=env, pass_fds=tuple(fds))
    def forward(signum, _frame):
        try:
            proc.send_signal(signum)
        except ProcessLookupError:
            pass
    for sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(sig, forward)
    rc = proc.wait()
    sys.exit(128 - rc if rc < 0 else rc)
except OSError as e:
    print("copy lock unavailable: " + str(e), file=sys.stderr)
    sys.exit(1)
' "$STATE/copy.advisory.lock" "$CMD" "$0" "$EVENT"
fi
unset HQ_BACKUP_KERNEL_LOCKED

TS="${HQ_BACKUP_TAG:-$(TZ=Asia/Seoul date +%Y%m%d-%H%M%S)-$$}"
NOW=$(date +%s)
if ! [[ "$NOW" =~ ^[0-9]+$ ]]; then echo "backup clock unavailable" >&2; exit 1; fi
T0=$NOW

# Recovery is serialized separately for each tier. Only ESRCH proves death;
# missing PID, EPERM and other unknown errors leave the owner untouched.
HELD_LOCKS=()
CURRENT_WORK=""
CLEANED_WORK=0
cleanup_copy_locks() {
  local lock
  if [ -n "$CURRENT_WORK" ]; then rm -rf -- "$CURRENT_WORK" || echo "work copy cleanup failed: $CURRENT_WORK" >&2; fi
  # bash 3.2 (the Mac's) calls an empty array unbound under set -u
  for lock in ${HELD_LOCKS[@]+"${HELD_LOCKS[@]}"}; do rm -rf "$lock"; done
}
trap cleanup_copy_locks EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP

# t1, t2 and full take a copy lock and clear old work; daily and
# measure-daily do not. Their recent work remains protected for six hours.
cleanup_old_work() {
  python3 - "$WORK" "$LEDGER" "$TS" "$CMD" "$NOW" <<'PY'
import os, re, shutil, sys, time
work, ledger, tag, cmd, now = sys.argv[1:]
removed = young = other = current = failed = 0
errors = []
try:
    entries = list(os.scandir(work))
except OSError as e:
    entries = []
    failed += 1
    errors.append('scan=' + str(e))
for entry in entries:
    try:
        if not entry.is_dir(follow_symlinks=False) or not re.fullmatch(r'(?:t1|t2|daily)-.+', entry.name):
            other += 1
        elif entry.name in ('t1-' + tag, 't2-' + tag, 'daily-' + tag):
            current += 1
        elif entry.stat(follow_symlinks=False).st_mtime >= int(now) - 21600:
            young += 1
        else:
            shutil.rmtree(entry.path)
            removed += 1
    except OSError as e:
        failed += 1
        errors.append(repr(entry.name) + '=' + str(e))
try:
    os.makedirs(os.path.dirname(os.path.abspath(ledger)), exist_ok=True)
    with open(ledger, 'a', encoding='utf-8') as out:
        if out.tell() == 0:
            out.write('ts\tcmd\tmode\tresult\tseconds\tdbs_ok\tdetail\n')
        detail = f'removed={removed} retained={young + other + current + failed} young={young} other={other} current={current} failed={failed}'
        if errors:
            detail += ' errors=' + repr(errors)
        out.write(f'{tag}\t{cmd}\twork-cleanup\t{"FAIL" if failed else "OK"}\t{int(time.time()) - int(now)}\t-\t{detail}\n')
except OSError as e:
    print('work cleanup ledger failed: ' + str(e), file=sys.stderr)
PY
}
acquire_copy_lock() {
  local name="$1" tier="$2" mode="${3:-acquire}" lock="$STATE/$1" reap="$STATE/${1%.lock}.reap"
  local owner current probe now reclaimed
  while :; do
    if [ "$mode" = acquire ]; then
      if mkdir "$lock" 2>/dev/null; then
        HELD_LOCKS+=("$lock")
        printf '%s\n' "$$" > "$lock/pid" || return 1
        printf '%s\n' "$tier" > "$lock/tier" || return 1
        if [ "$CLEANED_WORK" = 0 ]; then CLEANED_WORK=1; cleanup_old_work || echo "work cleanup failed" >&2; fi
        return 0
      fi
    else
      [ -d "$lock" ] || return 0
    fi
    # The normal t1 path cannot reap the legacy directory without holding
    # its advisory inode: an older process could be recovering it concurrently.
    if [ "$CMD" = t1 ] && [ "${HQ_BACKUP_RECOVER_ONLY:-0}" != 1 ]; then return 75; fi
    owner=$(cat "$lock/pid" 2>/dev/null)
    if [[ "$owner" =~ ^[1-9][0-9]*$ ]]; then
      probe=$(LC_ALL=C kill -0 "$owner" 2>&1) && probe=""
      if [[ "$probe" == *"No such process"* ]]; then
        if mkdir "$reap" 2>/dev/null; then
          printf '%s\n' "$$" > "$reap/pid"
          reclaimed=0
          current=$(cat "$lock/pid" 2>/dev/null)
          probe=$(LC_ALL=C kill -0 "$owner" 2>&1) && probe=""
          if [ "$current" = "$owner" ] && [[ "$probe" == *"No such process"* ]] && rm -rf "$lock"; then reclaimed=1; fi
          rm -f "$reap/pid" && rmdir "$reap" || { echo "copy lock recovery cleanup failed" >&2; return 1; }
          [ "$reclaimed" = 1 ] && continue
        else
          # The shared advisory lock excludes a live reaper, including one
          # that died between mkdir and PID publication. Only remove an empty directory.
          current=$(cat "$reap/pid" 2>/dev/null)
          if [ ! -e "$reap/pid" ] && rmdir "$reap" 2>/dev/null; then
            continue
          fi
          if [[ "$current" =~ ^[1-9][0-9]*$ ]]; then
            probe=$(LC_ALL=C kill -0 "$current" 2>&1) && probe=""
            if [[ "$probe" == *"No such process"* ]]; then
              rm -f "$reap/pid" && rmdir "$reap" 2>/dev/null || true
              continue
            fi
          fi
        fi
      fi
    fi
    [ "$CMD" = t2 ] || return 75
    now=$(date +%s)
    if ! [[ "$now" =~ ^[0-9]+$ ]]; then echo "backup clock unavailable while waiting for copy lock" >&2; return 1; fi
    if [ $(( now - NOW )) -ge 600 ]; then echo "copy lock wait timed out after 600 seconds" >&2; return 75; fi
    sleep 1
  done
}
if [ "${HQ_BACKUP_RECOVER_ONLY:-0}" = 1 ]; then
  acquire_copy_lock copy.lock t1 acquire
  exit $?
fi
if [[ "$CMD" =~ ^(t1|t2|full)$ ]]; then
  mkdir -p "$STATE" || exit 1
  if [ "$CMD" != t1 ]; then
    acquire_copy_lock copy-t2.lock t2 || exit $?
    # The legacy kernel lock rules out a concurrently starting old script.
    if [ "$CMD" = t2 ]; then acquire_copy_lock copy.lock t2 check || exit $?; fi
  fi
  if [ "$CMD" != t2 ]; then acquire_copy_lock copy.lock "$CMD" || exit $?; fi
fi
# The Python supervisor retains its descriptors for the backup; bash needs its
# copies only while recovering directories, before spawning long-lived children.
for lock_fd in ${HQ_BACKUP_LOCK_FDS:-}; do
  [[ "$lock_fd" =~ ^[0-9]+$ ]] && eval "exec ${lock_fd}>&-"
done
unset HQ_BACKUP_LOCK_FDS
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
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$TS" "$CMD" "$1" "$2" "$(( $(date +%s) - T0 ))" "$3" "peer=${PEER:-local} $4" >> "$LEDGER"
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
    bun_sqlite "$SRC/$rel" "$out" || { rm -f "$out"; return 1; }
  else
    { sqlite3 -batch -cmd ".timeout 20000" "$SRC/$rel" ".backup '$out'" \
      || { rm -f "$out" && sqlite3 -batch -cmd ".timeout 20000" "$SRC/$rel" "VACUUM INTO '$out'"; }; } \
      && sqlite3 -batch "$out" "pragma journal_mode=DELETE;" >/dev/null || return 1
  fi
  # Stable attributes let rsync link an unchanged snapshot. WAL-only changes
  # can keep the source mtime, so the push must also compare content.
  touch -r "$SRC/$rel" "$out"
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

# What the large copy holds beside the ledgers, so that a lost headquarters can be set up again: seat documents and tools, the notes of the
# assistant, and lists of what this machine runs. Names that sound like a secret and launch agents with inline values stay out.
stage_house_papers() {
  local st="$1" work slug f
  if [ -d "$HQ/seat-state" ]; then
    (cd "$HQ/seat-state" && {
      find . -maxdepth 2 -type f \( -name '*.md' -o -name '*.tsv' -o -name '*.yaml' -o -name '*.yml' -o -name '*.json' -o -name '*.txt' \) -size -5M
      find . -mindepth 3 -maxdepth 3 -type f -path './*/tools/*' \( -name '*.sh' -o -name '*.py' -o -name '*.ts' -o -name '*.tsv' -o -name '*.json' -o -name '*.md' \) -size -5M
    } 2>/dev/null) | grep -v -i -E 'token|secret|credential|password|auth\.json' > "$st/.house-papers" || true
    mkdir -p "$st/seat-state" || return 1
    rsync -a --files-from="$st/.house-papers" "$HQ/seat-state/" "$st/seat-state/" 2>>"$st/.err"
    case $? in 0|23|24) ;; *) return 1 ;; esac # a document may be renamed or removed while it is read
  fi
  mkdir -p "$st/claude-memory" "$st/host/LaunchAgents" || return 1
  for work in $ASSISTANT_NOTES_OF; do
    slug=$(printf '%s' "$HQ/$work" | tr '/.' '--')
    if [ -d "$HOME/.claude/projects/$slug/memory" ]; then rsync -a "$HOME/.claude/projects/$slug/memory/" "$st/claude-memory/$slug/" 2>>"$st/.err" || return 1; fi
  done
  # Lists for a person. A tool that is missing or gives no answer in time leaves an empty one and stops nothing.
  brief() { perl -e 'alarm 10; exec @ARGV or exit 127' "$@" </dev/null; }
  brief crontab -l > "$st/host/crontab.txt" 2>/dev/null
  brief launchctl list 2>/dev/null | grep elanous > "$st/host/launchctl-list.txt"
  for f in "$HOME"/Library/LaunchAgents/*elanous*.plist; do
    [ -f "$f" ] || continue
    if grep -q -i -E 'token|api_key|secret|password' "$f"; then basename "$f" >> "$st/host/LaunchAgents/_skipped-has-values.txt"; else cp "$f" "$st/host/LaunchAgents/"; fi
  done
  brief tailscale serve status --json > "$st/host/tailscale-serve.json" 2>/dev/null
  brief eln hq lease status > "$st/host/hq-lease.txt" 2>&1
  brief eln --version > "$st/host/eln-version.txt" 2>&1
  ls "$HQ/pub" > "$st/host/pub-list.txt" 2>/dev/null
  return 0
}

# Is the machine too busy for a large copy now? Prints the reason. Only a scheduled t2 steps back, never one somebody asked for.
t2_yields() {
  [ -n "$T2_YIELDS" ] && [ "$CMD" = t2 ] && [ -z "$EVENT" ] || return 1
  python3 - "$LEDGER" $T2_YIELDS "${HQ_BACKUP_LOAD_PER_CORE:-}" <<'PY'
import os, sys, time
from datetime import datetime
ledger, ratio, fresh, given = sys.argv[1], float(sys.argv[2]), float(sys.argv[3]), sys.argv[4]
load = float(given) if given else os.getloadavg()[0] / (os.cpu_count() or 1)
last = None
try:
    with open(ledger, encoding='utf-8') as rows:
        for row in rows:
            cols = row.rstrip('\n').split('\t')
            if len(cols) >= 4 and cols[1] in ('t2', 'full', 'daily') and cols[2] == 't2' and cols[3] == 'OK':
                last = datetime.strptime('-'.join(cols[0].split('-')[:2]) + '+0900', '%Y%m%d-%H%M%S%z').timestamp()  # rows carry Korean time
except (OSError, ValueError):
    last = None  # not known when the last good copy was made: make one
if last is None or load <= ratio or time.time() - last >= fresh:
    raise SystemExit(1)
print('load/ncpu=%.2f > %s, last good copy %d min old' % (load, sys.argv[2], (time.time() - last) / 60))
PY
}

push_tier_local() {
  local tier="$1" stage="$2" prev
  local link_dest=()
  mkdir -p "$RROOT/$tier/.incoming" || return 1
  prev=$(readlink "$RROOT/$tier/latest" 2>/dev/null || :)
  [ -z "$prev" ] || link_dest+=("--link-dest=../$prev")
  # SQLite snapshots have a fresh mtime even when their bytes have not changed.
  # Compare bytes before linking to an immutable previous generation.
  rsync -a --checksum --delete ${link_dest[@]+"${link_dest[@]}"} --exclude='.paths' --exclude='.err' --exclude='.standby-tools' --exclude='.house-papers' "$stage/" "$RROOT/$tier/.incoming/" || return 1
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
  RSYNC_OLD_ARGS=1 rsync -a --checksum --delete --rsync-path="nice -n $COPY_NICE sh -c 'if command -v ionice >/dev/null; then exec ionice -c 3 rsync \"\$@\"; else exec rsync \"\$@\"; fi' sh" -e "$SSH" $ld --exclude='.paths' --exclude='.err' --exclude='.standby-tools' --exclude='.house-papers' "$stage/" "$PEER:$remote_dest" 2>>"$stage/.err" || return 1
  $SSH "$PEER" "cd -- $remote_tier && mv .incoming $(remote_quote "$TS") && ln -sfn -- $(remote_quote "$TS") latest && ln -sfn -- $(remote_quote "$tier/$TS") '../latest-$tier'"
}

# MIRROR-KEEPS-ITS-BASE (12-23): t1 runs every few minutes with about a thousand files, and each run copied the whole t2 base
# (110,000 files) again. On a busy standby that took over 15 minutes, so 6 of 7 runs were cut and the mirror fell behind. Two complete
# generations take turns: the replaced mirror is the next working copy. It keeps its base while t2 is the same generation, and only what
# t1 brings or drops is written. rsync writes a new file and renames it, and nothing here is a link: no copy shares a file with t1 or t2.
mirror_db_names() { { cat "$1/dbs"; sed 's/\.zst$//' "$1/t1" | grep -E '\.(db|sqlite)$' || true; } | sort -u; }
# Is database $2 under $1 sound? A host without zstd holds it packed: then only its first bytes can be read. With zstd it must unpack to a sound one.
mirror_db_sound() {
  local held rc=0
  if [ -f "$1/$2" ]; then sqlite_quick_check "$1/$2" </dev/null; return; fi
  if [ ! -f "$1/$2.zst" ]; then return 1; fi
  if ! command -v zstd >/dev/null 2>&1; then [ "$(head -c 4 "$1/$2.zst" | od -An -tx1 | tr -d ' \n')" = 28b52ffd ]; return; fi
  held=$(mktemp) || return 1
  { zstd -d -q -f "$1/$2.zst" -o "$held" </dev/null && sqlite_quick_check "$held" </dev/null; } || rc=1
  rm -f "$held"
  return "$rc"
}
# Are the databases of the mirror in place sound? One without its lists was made before they existed and is copied again.
mirror_sound_body() {
  local f
  if [ ! -f "$1/.mirror-applied" ] || [ ! -f "$1/.mirror-parts/dbs" ] || [ ! -f "$1/.mirror-parts/t1" ]; then return 1; fi
  while IFS= read -r f; do
    if ! mirror_db_sound "$1" "$f"; then echo "damaged or missing database: $f" >&2; return 1; fi
  done < <(mirror_db_names "$1/.mirror-parts")
}
# What the standby itself says about the declaration it would be promoted with. A broken one never replaces a good mirror.
declaration_lint() {
  if [ ! -f "$1" ]; then echo absent; return; fi
  if ! command -v eln >/dev/null 2>&1; then echo unmeasured; return; fi
  { perl -e 'alarm 60; exec @ARGV or exit 127' eln federation lint --file "$1" --json 2>/dev/null </dev/null || :; } | python3 -c 'import json, sys
try: rows = json.load(sys.stdin)
except Exception: print("parse-fail"); sys.exit()
errors = sum(1 for row in rows if row.get("level") == "error")
print("declaration-fail" if any(row.get("code") == "declaration" for row in rows) else "ok(info:%d-error)" % errors)' 2>/dev/null || echo parse-fail
}
# WHO-LAYS-THE-MIRROR (01-01): the part that runs on the standby went on for up to an hour after its copy was cut here, and the next copy wrote
# into the same folder beside it. It ends with the one who called it, and one run at a time lays the mirror. The place is a kernel lock on
# descriptor 9: it goes free with the last process that holds it, so nothing stale is left to clear.
leave_with_caller() {
  local me=$$ line="$PPID" pid="$PPID"
  ps -o pid= -p "$me" >/dev/null 2>&1 || return 0 # callers cannot be read here: no watch, never a wrong end
  while pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' '); [ "${pid:-0}" -gt 1 ]; do line="$line $pid"; done
  (
    caller_gone() { for pid in $line; do ps -o pid= -p "$pid" >/dev/null 2>&1 || return 0; done; return 1; }
    while sleep "${CALLER_CHECK_SEC:-5}"; do # wait-reason: the caller's end sends no signal through ssh
      ps -o pid= -p "$me" >/dev/null 2>&1 || exit 0
      if caller_gone && sleep 1 && caller_gone; then break; fi # wait-reason: a second look, so that one missed answer ends nothing
    done
    own=$(sh -c 'echo $PPID')
    kill -TERM $(ps -axo pid=,ppid= | awk -v top="$me" -v own="$own" '{ up[$1] = $2 }
      END { for (p in up) { q = p; for (n = 0; q > 1 && n < 99; n++) { if (q == own) break; if (q == top) { print p; break } q = up[q] } } }')
  ) </dev/null >/dev/null 2>&1 &
  CALLER_WATCH=$!
  trap 'kill "$CALLER_WATCH" 2>/dev/null || :' EXIT
}
hold_mirror() {
  mkdir -p "$(dirname "$1")" && { exec 9>"$1.writer"; } 2>/dev/null || { echo "mirror=REFUSED(no place for it)"; return 1; }
  python3 -c 'import fcntl, sys, time
for left in range(int(sys.argv[1]), -1, -1):
    try: fcntl.flock(9, fcntl.LOCK_EX | fcntl.LOCK_NB); sys.exit(0)
    except OSError: time.sleep(1 if left else 0) # wait-reason: another run holds the lock
sys.exit(1)' "${MIRROR_WAIT_SEC:-30}" \
    || { echo "mirror=REFUSED(another run is laying it)"; return 1; }
}
apply_mirror_body() {
  local tag="$1" base_root="$2" mirror_dir="$3" standby_seat_state="${4:-}"
  local next_dir="${mirror_dir}.incoming" t1="$2/t1/latest/elanous" t2 t2_root
  local parts="$next_dir/.mirror-parts" base="" held="" rel real f stale ok=0 n=0 lint
  lint=$(declaration_lint "$t1/federation.yaml")
  case "$lint" in *-fail) echo "mirror=REFUSED lint=$lint"; return 1 ;; esac
  mkdir -p "$parts" || return 1
  rm -rf "$next_dir/.mirror-applied" "$next_dir/seat-state-tools"
  if [ -L "$base_root/t2/latest" ]; then base=$(readlink "$base_root/t2/latest") || return 1; fi
  t2_root="$base_root/t2/${base:-.no-snapshot}"
  t2="$t2_root/elanous"
  if [ -f "$parts/base" ]; then held=$(cat "$parts/base"); fi
  # Skip symlinks entirely: the promotion mirror must contain only real files and directories.
  if [ -z "$base" ] || [ "$base" != "$held" ]; then
    rm -f "$parts/base" "$parts/t1"
    if [ -d "$t2" ]; then rsync -a --no-links "$t2/" "$next_dir/" || return 1; fi
    # An interrupted generation may contain files since removed from both source tiers.
    while IFS= read -r -d '' stale; do
      rel="${stale#"$next_dir/"}"
      [ -f "$t2/$rel" ] || rm -f "$stale"
    done < <(find "$next_dir" -path "$parts" -prune -o -type f -print0)
    if command -v zstd >/dev/null 2>&1; then
      find "$next_dir" -name '*.zst' -exec zstd -d -q -f --rm {} \; || return 1
    fi
    (cd "$next_dir" && find . \( -name '*.db' -o -name '*.sqlite' \) -type f) > "$parts/dbs" || return 1
    if [ -n "$base" ]; then printf '%s\n' "$base" > "$parts/base" || return 1; fi
  elif [ -f "$parts/t1" ]; then
    # What the last t1 laid over the base and this one no longer has goes back to the base.
    while IFS= read -r rel; do
      if [ -f "$t1/$rel" ]; then continue; fi
      real="${rel%.zst}"
      rm -f "$next_dir/$rel" "$next_dir/$real"
      for f in "$real" "$real.zst"; do
        if [ ! -f "$t2/$f" ]; then continue; fi
        rsync -a --no-links "$t2/$f" "$next_dir/$f" </dev/null || return 1
        case "$f" in *.zst) if command -v zstd >/dev/null 2>&1; then zstd -d -q -f --rm "$next_dir/$f" </dev/null || return 1; fi ;; esac
      done
    done < "$parts/t1"
  fi
  if [ -d "$t1" ]; then
    # Until this t1 is laid down whole, the list names the files of both: after a cut run, what the older one brought still goes back.
    (cd "$t1" && find . -type f) > "$parts/t1.next" || return 1
    { cat "$parts/t1.next"; if [ -f "$parts/t1" ]; then cat "$parts/t1"; fi; } | sort -u > "$parts/t1.both" || return 1
    mv "$parts/t1.both" "$parts/t1" || return 1
    # SQLite snapshots can change in the WAL without changing size or source mtime.
    rsync -a --checksum --no-links "$t1/" "$next_dir/" </dev/null || return 1
    while IFS= read -r rel; do
      case "$rel" in *.zst) if command -v zstd >/dev/null 2>&1; then zstd -d -q -f --rm "$next_dir/$rel" </dev/null || return 1; fi ;; esac
    done < "$parts/t1.next"
    mv "$parts/t1.next" "$parts/t1" || return 1
  else
    : > "$parts/t1"
  fi
  while IFS= read -r f; do
    n=$((n + 1))
    if mirror_db_sound "$next_dir" "$f"; then
      ok=$((ok + 1))
    else
      echo "damaged or missing database: $f" >&2
      rm -f "$next_dir/$f" "$next_dir/$f.zst" "$parts/base"
    fi
  done < <(mirror_db_names "$parts")
  if [ "$ok" -eq "$n" ]; then
    if [ -d "$t2_root/seat-state" ]; then
      mkdir -p "$next_dir/seat-state-tools" || return 1
      rsync -a --no-links "${STANDBY_TOOL_EX[@]}" "${STANDBY_TOOL_ONLY[@]}" "$t2_root/seat-state/" "$next_dir/seat-state-tools/" || return 1
      if [ -n "$standby_seat_state" ]; then
        mkdir -p "$standby_seat_state" || return 1
        rsync -a --backup --suffix=.pre-hqmove "${STANDBY_TOOL_EX[@]}" "${STANDBY_TOOL_ONLY[@]}" "$t2_root/seat-state/" "$standby_seat_state/" || return 1
      fi
    fi
    printf '%s %s\n' "$(date +%s)" "$tag" > "$next_dir/.mirror-applied"
    trap '' TERM # a run ended between the two moves would leave no mirror
    if [ -d "$mirror_dir" ]; then mv "$mirror_dir" "${mirror_dir}.old-${tag}" || return 1; fi
    if ! mv "$next_dir" "$mirror_dir"; then
      if [ -d "${mirror_dir}.old-${tag}" ]; then mv "${mirror_dir}.old-${tag}" "$mirror_dir"; fi
      echo "mirror=REFUSED(publish)"
      return 1
    fi
    # The replaced mirror is the next working copy; interrupted copies never replace a complete one.
    if [ -d "${mirror_dir}.old-${tag}" ]; then mv "${mirror_dir}.old-${tag}" "$next_dir" || return 1; fi
    trap - TERM
    echo "mirror=applied dbs=$ok/$n lint=$lint"
  else
    # The damaged file is gone and the base is read again in full next time; the rest of the working copy is kept.
    echo "mirror=REFUSED dbs=$ok/$n lint=$lint"
    return 1
  fi
}

apply_mirror() {
  local standby_seat_state="${HQ_BACKUP_STANDBY_SEAT_STATE:-}"
  if [ "$LOCAL_MODE" = "1" ]; then
    (hold_mirror "$MIRROR" && apply_mirror_body "$TS" "$RROOT" "$MIRROR" "$standby_seat_state")
  else
    [ -n "$PEER" ] || { echo "mirror=REFUSED(no-peer)"; return 1; }
    {
      declare -f bun_sqlite sqlite_quick_check rsync mirror_db_names mirror_db_sound declaration_lint leave_with_caller hold_mirror apply_mirror_body
      declare -p STANDBY_TOOL_EX STANDBY_TOOL_ONLY COPY_NICE COPY_IDLE
      cat <<'AM'
set -eu
export PATH="$PATH:$HOME/.bun/bin:$HOME/.local/share/elanous/bin"
leave_with_caller
hold_mirror "$3"
apply_mirror_body "$@"
AM
    } | $SSH "$PEER" "bash -s -- $(remote_quote "$TS") $(remote_quote "$RROOT") $(remote_quote "$MIRROR") $(remote_quote "${HQ_BACKUP_STANDBY_SEAT_STATE:-}")"
  fi
}

mirror_sound() {
  if [ "$LOCAL_MODE" = "1" ]; then mirror_sound_body "$MIRROR"; return; fi
  { declare -f bun_sqlite sqlite_quick_check mirror_db_names mirror_db_sound mirror_sound_body
    printf '%s\n' 'export PATH="$PATH:$HOME/.bun/bin:$HOME/.local/share/elanous/bin"' 'mirror_sound_body "$1"'
  } | $SSH "$PEER" "bash -s -- $(remote_quote "$MIRROR")"
}

note_t2_gap() {
  local limit="${T2_SUCCESS_LIMIT_SEC:-}" verdict now age file key
  [ -n "$limit" ] || return 0
  [[ "$limit" =~ ^[0-9]+$ ]] || { echo "t2 success limit is not a number" >&2; return 1; }
  verdict=$(python3 - "$LEDGER" "$limit" <<'PY'
import sys, time
from datetime import datetime
ledger, limit = sys.argv[1], int(sys.argv[2])
now = int(time.time())
last = None
try:
    with open(ledger, encoding="utf-8") as handle:
        for line in handle:
            cols = line.rstrip("\n").split("\t")
            if len(cols) >= 4 and cols[1] == "t2" and cols[2] == "t2" and cols[3] == "OK":
                last = cols[0]
except OSError as error:
    print("unread " + str(error))
    raise SystemExit(2)
if last is None:
    age = 0
else:
    try:
        stamp = datetime.strptime(last.split("-", 1)[0] + "-" + last.split("-", 2)[1], "%Y%m%d-%H%M%S")
    except (IndexError, ValueError):
        print("unread bad-ledger-time")
        raise SystemExit(2)
    age = max(0, now - int(stamp.timestamp()))
print(("open" if age >= limit else "fresh") + " " + str(now) + " " + str(age))
PY
  ) || { echo "t2 gap could not be read" >&2; return 1; }
  case "$verdict" in
    fresh*) return 0 ;;
    open*) ;;
    *) echo "t2 gap could not be read: $verdict" >&2; return 1 ;;
  esac
  now=${verdict#open }; now=${now%% *}; age=${verdict##* }
  file="$STATE/incidents/t2-no-success"
  if [ -f "$file" ]; then
    [ -r "$file" ] || { echo "t2 incident could not be read" >&2; return 1; }
    echo "t2 incident already open"; return 0
  fi
  mkdir -p "$STATE/incidents" || return 1
  key="hq-survival-backup-t2-no-success"
  printf 'key=%s\nopened=%s\nage_sec=%s\nlimit_sec=%s\n' "$key" "$now" "$age" "$limit" > "$file.tmp.$$" || return 1
  mv "$file.tmp.$$" "$file" || return 1
  echo "t2 incident opened key=$key"
}

run_t2() {
  local st="$WORK/t2-$TS" f fail=0 busy
  if busy=$(t2_yields); then ledger t2 SKIP-LOAD "-" "$busy"; echo "t2 SKIP-LOAD · $busy"; return 0; fi
  CURRENT_WORK="$st"
  mkdir -p "$st/elanous"
  for f in $T2_SQLITE; do sqlite_snap "$f" "$st" || fail=$((fail + 1)); done
  stage_files "$T2_PATHS" "$st" || fail=$((fail + 1))
  stage_standby_tools "$st" || fail=$((fail + 1))
  stage_house_papers "$st" || fail=$((fail + 1))
  if [ "$fail" -eq 0 ]; then
    if [ "$LOCAL_MODE" = "1" ]; then push_tier_local t2 "$st" || fail=$((fail + 1))
    else push_tier_remote t2 "$st" || fail=$((fail + 1)); fi
  fi
  local res="OK"
  [ "$fail" -eq 0 ] || res="FAIL"
  ledger t2 "$res" "-" "event=${EVENT:--} stage_fail=$fail"
  rm -rf "$st"
  if [ "$res" = "OK" ]; then rm -f "$STATE/incidents/t2-no-success"; else note_t2_gap || true; fi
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
  if "$@" 2> "$heard"; then
    timings="${timings}${timings:+,}${name}:$(( $(date +%s) - t0 ))s"
    cat "$heard" >&2; rm -f "$heard"; return 0
  fi
  timings="${timings}${timings:+,}${name}:$(( $(date +%s) - t0 ))s"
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

# A pre-upgrade row cannot establish which peer owns the mirror. Re-apply it once
# rather than allowing SAME-CONTENT to strand that peer without attributable evidence.
mirror_has_peer_evidence() {
  [ -n "$PEER" ] && awk -F '\t' -v peer="$PEER" '
    $2 == "t1" && index($0, "mirror=") {
      n = split($0, words, /[[:space:]]+/); owned = 0
      for (i = 1; i <= n; i++) if (words[i] == "standby=" peer) owned = 1
      if (owned) good = ($4 == "OK" && $0 ~ /mirror=applied dbs=[0-9]+\/[0-9]+/)
    }
    END { exit !good }
  ' "$LEDGER"
}

run_t1() {
  local st="$WORK/t1-$TS" f fail=0 h lasth mir="mirror=skipped" vault_note="" why="" timings=""
  CURRENT_WORK="$st"
  mkdir -p "$st/elanous"
  for f in $T1_SQLITE; do step "snapshot:$f" sqlite_snap "$f" "$st"; done
  step stage stage_files "$T1_PATHS" "$st"
  if { [ -e "$SRC/config.json" ] || [ -L "$SRC/config.json" ]; } && ! command -v age >/dev/null 2>&1; then
    vault_note=" · vault bundle skipped: age missing"
  fi
  if ! step config-redaction stage_redacted_config "$st" vault; then
    ledger t1 FAIL "-" "event=${EVENT:--} config-redaction-failed · $why timings=$timings"
    rm -rf "$st"
    echo "t1 FAIL · config-redaction-failed"
    return 1
  fi
  # Include the ciphertext so a secret-only change cannot be skipped.
  if ! step hash hash_step; then
    ledger t1 FAIL "-" "event=${EVENT:--} hash-failed$vault_note · $why timings=$timings"
    rm -rf "$st"
    echo "t1 FAIL · hash-failed$vault_note"
    return 1
  fi
  lasth=$(getst t1.hash "")
  if [ "$h" = "$lasth" ] && [ "$fail" -eq 0 ] && [ "$FORCE_APPLY_MIRROR" != "1" ] && [ "$(getst mirror.peer)" = "$PEER" ] && mirror_has_peer_evidence && mirror_sound; then
    ledger t1 SAME-CONTENT "-" "event=${EVENT:--} hash=$h$vault_note timings=$timings"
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
  ledger t1 "$res" "-" "event=${EVENT:--} hash=$h standby=$PEER $mir$vault_note${why:+ · $why} timings=$timings"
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
  t2-gap) note_t2_gap || exit 1 ;;
  full|daily)
    # Refresh t2 before mirroring t1 so daily events cannot starve t2 or publish stale trigger state.
    EVENT="${EVENT:-$CMD}"
    run_t2 || exit 1
    T0=$(date +%s)
    FORCE_APPLY_MIRROR=1 run_t1
    ;;
  prune|ready|lag|drill|restore-drill|restore-stage|measure-daily)
    echo "$CMD is not in this script: its trigger keeps the script it has. Nothing was done." >&2
    exit 2 ;;
  *)
    echo "usage: $0 <targets|fingerprint|t1|t2|full|daily> [--event <name>]" >&2
    exit 2
    ;;
esac
