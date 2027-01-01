/** Moving a filled ~/fleet-work from the root disk to the data disk, so that no file is lost:
 *  the folder is renamed in one step and the link put in its place, so new files go to the data disk at once; then the renamed folder is
 *  copied beside the target, compared, and joined to the target without overwriting. The renamed folder goes away only when every file of it is
 *  in the target. If not it stays, `<folder>.why` says why, and the probe reports it until it is gone. */
export function workMoveShell(): string {
  return `
dev() { df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $1}'; }
fits() { [ "$(find "$1" -printf '%k\\n' | awk '{n+=$1} END {print n+0}')" -lt "$(df -Pk "$M" | awk 'NR==2 {print $4+0}')" ]; }
in_use() { [ -d /proc/self ] && [ -n "$(find /proc/[0-9]*/cwd /proc/[0-9]*/fd -maxdepth 1 \\( -lname "$1" -o -lname "$1/*" \\) -print 2>/dev/null | head -1)" ]; }
# Every path with its kind, and the size of each file: the count and the sizes in one list.
sizes() { (cd "$1" && find . -mindepth 1 \\( -type d -printf 'd %p\\n' -o -printf '%y %s %p\\n' \\) | sort); }
# The same with the file itself instead of its size: a file of another writer under the same name is another file.
files() { (cd "$1" && find . -mindepth 1 \\( -type d -printf 'd %p\\n' -o -printf '%i %p\\n' \\) | sort); }
keep() { printf '%s\\n' "$2" > "$1.why" || true; return 1; }
finish() {
  old=$1; stage="$M/fleet-work.incoming-\${old##*.moving-}"
  rm -rf "$stage"
  if [ "$(find "$old" -maxdepth 0 -printf ok 2>/dev/null)" != ok ]; then keep "$old" 'this server cannot compare folders'; return 1; fi
  if in_use "$(cd "$old" && pwd -P)"; then keep "$old" 'a running program still uses it'; return 1; fi
  if ! fits "$old"; then keep "$old" 'the data disk has no room for it'; return 1; fi
  before=$(sizes "$old") || return 1
  if ! cp -a "$old" "$stage"; then rm -rf "$stage"; keep "$old" 'the copy did not finish'; return 1; fi
  if [ "$before" != "$(sizes "$stage")" ]; then rm -rf "$stage"; keep "$old" 'the copy is not equal'; return 1; fi
  # Links, not a second copy: it needs no room, and a file that is already in the target stays as it is.
  cp -aln "$stage/." "$TARGET/" 2>/dev/null || true
  missing=$({ files "$stage"; files "$TARGET" | sed 'p'; } | sort | uniq -u | head -1)
  rm -rf "$stage"
  if [ -n "$missing" ]; then keep "$old" "not the same file on the data disk: \${missing#* }"; return 1; fi
  if [ "$before" != "$(sizes "$old")" ] || in_use "$(cd "$old" && pwd -P)"; then keep "$old" 'it changed during the copy'; return 1; fi
  rm -rf "$old" "$old.why"
}
finish_all() {
  bad=0
  for old in "$FW".moving-*; do
    if [ -d "$old" ] && [ ! -L "$old" ]; then finish "$old" || bad=1; fi
  done
  return $bad
}
one_at_a_time() {
  command -v flock >/dev/null 2>&1 || return 0
  exec 9>"$M/.fleet-work-move.lock" && flock -n 9
}`;
}

/** One line per folder that is not fully moved: its path and the reason. */
export const workLeftProbe = (work: string): string => `for w in ${work} ${work}.moving-*; do
  case "$w" in *.why) continue ;; esac
  if [ -d "$w" ] && [ ! -L "$w" ]; then
    if [ -s "$w.why" ]; then echo "work_left=$w ($(head -1 "$w.why" | cut -c1-200))"
    elif [ "$w" != ${work} ]; then echo "work_left=$w (the move is not finished)"; fi
  fi
done`;
