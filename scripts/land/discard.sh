# One deletion at a time on a server. Prefixed to the scripts a check runs there (sh and bash).
# 12-23 msb1: every check that ended deleted its own folder of about 100,000 files, five at once. Making 1,000 empty files took 3.4 s
# instead of 0.3, and the checks still running waited for the disk. A rename is instant, so the check ends now and one process deletes.
# discard <path>... : the same paths the caller deleted itself before. When a path cannot be moved it is deleted here, as before.
discard() {
  discard_home="${ELN_DISCARD_HOME:-$HOME/.cache/eln-discard}"
  mkdir -p "$discard_home/roots" 2>/dev/null
  for discard_path in "$@"; do
    [ -n "$discard_path" ] && { [ -e "$discard_path" ] || [ -L "$discard_path" ]; } || continue
    # Beside the folder, so it is a rename on the same disk and never a copy.
    discard_to="$(dirname -- "$discard_path")/.eln-discard"
    mkdir -m 700 "$discard_to" 2>/dev/null
    if [ -d "$discard_to" ] && [ ! -L "$discard_to" ] && [ -O "$discard_to" ] &&
      printf '%s\n' "$discard_to" > "$discard_home/roots/$(printf %s "$discard_to" | cksum | tr -d ' ')" 2>/dev/null &&
      mv -- "$discard_path" "$discard_to/$(basename -- "$discard_path").$$.$(date +%s)" 2>/dev/null; then :
    else
      rm -rf -- "$discard_path" 2>/dev/null || { [ -L "$discard_path" ] || find -P "$discard_path" -type d -exec chmod u+rwx {} \; 2>/dev/null; rm -rf -- "$discard_path"; }
    fi
  done
  discard_work='
    H=$ELN_DISCARD_HOME tries=0 waited=0
    # A check that is unpacking a repository or installing parts goes first. Five minutes in all, so old folders never pile up for long.
    after_unpacking() {
      while [ "$waited" -lt 60 ] && ps -A -o command= 2>/dev/null | grep -v eln-discard-worker | grep -Eq "[g]it .*(clone|checkout|worktree add|reset --hard)|[b]un install"; do
        waited=$((waited+1)); sleep 5
      done
    }
    until mkdir "$H/lock" 2>/dev/null; do
      p=$(cat "$H/lock/pid" 2>/dev/null)
      # Someone is deleting: it looks again before it ends, so it takes these too. The name says a reused pid is not that process.
      [ -n "$p" ] && ps -p "$p" -o command= 2>/dev/null | grep -q eln-discard-worker && exit 0
      tries=$((tries+1)); [ "$tries" -ge 3 ] && rm -rf "$H/lock" || sleep 1
      [ "$tries" -ge 6 ] && exit 0
    done
    echo $$ > "$H/lock/pid"
    more=1
    while [ "$more" = 1 ]; do
      more=0
      for r in "$H"/roots/*; do
        [ -f "$r" ] && d=$(cat "$r") && case "$d" in */.eln-discard) ;; *) continue;; esac
        [ -d "$d" ] && [ ! -L "$d" ] && [ -O "$d" ] || continue
        for x in "$d"/* "$d"/.[!.]*; do
          [ -e "$x" ] || [ -L "$x" ] || continue
          after_unpacking
          rm -rf -- "$x" 2>/dev/null || { [ -L "$x" ] || find -P "$x" -type d -exec chmod u+rwx {} \; 2>/dev/null; rm -rf -- "$x" 2>/dev/null; }
          # What cannot be deleted stays and is not tried again in this round, so this ends.
          [ -e "$x" ] || more=1
        done
      done
    done
    rm -rf "$H/lock"'
  # THE-DELETER-OUTLIVES-THE-CHECK: a check runs in a scope of its own, and its box stops that scope with everything in it (check-box.sh). The deleter
  # was in there: 01-01 on 12 of 25 servers its lock named a dead process and up to 11 GB waited. So the user's service manager starts it, outside the check.
  # The text goes as a value: systemd reads `$$` and `${…}` in a command itself. Where there is no such manager it starts as before.
  if [ -e "${ELN_BOX_ROOT:-}/var/lib/systemd/linger/$(id -un)" ] && XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" systemd-run --user --quiet --collect \
    --unit="eln-discard-$$-$(date +%s)" -p Nice=19 --setenv=PATH="$PATH" --setenv=HOME="$HOME" --setenv=ELN_DISCARD_HOME="$discard_home" \
    --setenv=ELN_DISCARD_WORK="$discard_work" -- sh -c 'exec sh -c "$ELN_DISCARD_WORK" eln-discard-worker' </dev/null >/dev/null 2>&1; then :
  else ELN_DISCARD_HOME="$discard_home" nohup nice -n 19 sh -c "$discard_work" eln-discard-worker </dev/null >/dev/null 2>&1 &
  fi
}
