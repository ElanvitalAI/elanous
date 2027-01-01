// RECLAIMED-BODY-GOES-ON: the shell a server runs to copy the unfinished work of one mission into a checkpoint ref. It never touches the mission's own
// index or files. The rules of what may leave the server are here, so nothing that must stay is ever sent to HQ and filtered there.
import { checkpointTokenPatterns, OWN_COMMITS, QUIET, STOPPED, tokenPattern, type SpotCheckpointPolicy } from '../../worker/spot-checkpoint.js';

const quote = (x: string): string => `'${x.replaceAll("'", `'\\''`)}'`;

/** Ends one mission and copies its work. The copy says «stopped» only when nothing works below its folder `dir` any more; otherwise it is a plain
 *  notice copy, and the goal waits until the cloud says that the server is off. */
export const missionStopScript = (dir: string, end: string, goal: string, p: SpotCheckpointPolicy): string =>
  `(${QUIET}
  ${end} || exit 1
  if quiet ${dir} ${p.capsule.interruption.quietSec}; then cd ${dir}/tree && ${missionParkScript(goal, p, 'stopped')}; else cd ${dir}/tree && ${missionParkScript(goal, p, true)}; fi)`;

/** `from` is the newest commit HQ surely has: the main commit the mission last merged in, or the first commit of its folder (the main ref of a server can
 *  be days old). What main has itself is not the mission's, so a made-up key in a test of main stays as it is; a side branch it merged in is.
 *  The limit and the bytes reported are of the whole copy, also when most of it went with an earlier one.
 *  The index starts as a copy of the mission's own, so git reads only the changed files (12-23: 2–4 s in a full checkout, 33–56 s from HEAD).
 *  Left out, and named: login files, files with a token in them, and past the size limit first build output, then single large files. Whatever is
 *  left out may also sit in an earlier commit, so the copy then hangs on `from` and not on the mission's commits.
 *  The ref of a goal can be left from an earlier mission: a copy says which folder it is of and when that was made (with a date format `%gd` prints
 *  the time of the oldest entry, `HEAD@{1766…}`, and not its number, so commits do not change it), and the copy of another one is
 *  dropped first. An earlier copy of this same mission stays when the new one is too large: it is this work, a few minutes older.
 *  A notice always writes a copy; an interval writes none when nothing moved. The copy that says «stopped» is the last one: a copy begun before it
 *  ends after it without writing (the ref must still be what that copy found), and none begins after it. */
export function missionParkScript(goal: string, p: { readonly capsule: Pick<SpotCheckpointPolicy['capsule'], 'refPrefix' | 'neverCopy'>; readonly hq: { readonly missionCopy: Pick<SpotCheckpointPolicy['hq']['missionCopy'], 'copyMb' | 'fileMb' | 'buildOutput'> } }, notice: boolean | 'stopped'): string {
  const ref = `${p.capsule.refPrefix}${goal}`, paths = (x: readonly string[]): string => x.map(y => quote(`:(glob)${y}`)).join(' ');
  const never = paths(p.capsule.neverCopy), token = checkpointTokenPatterns().map(x => `-e ${quote(x)}`).join(' '), limit = p.hq.missionCopy.copyMb * 2 ** 20;
  const reason = notice === 'stopped' ? `${STOPPED} mission` : notice ? 'interruption-notice mission' : 'interval mission';
  return `(set -e
    t0=$(date +%s)
    start=$(git log -g --format=%H HEAD | tail -1)
    main=$(git merge-base HEAD refs/remotes/origin/main 2>/dev/null || true); from=\${main:-$start}; git merge-base --is-ancestor "$start" "$from" || from=$start
    own=$(git rev-parse --git-path index); folder="$(git rev-parse --show-toplevel) $(git log -g --date=unix --format=%gd HEAD | tail -1)"
    git log -1 --format=%B ${ref} -- 2>/dev/null | grep -qxF "folder=$folder" || git update-ref -d ${ref}
    was=$(git rev-parse -q --verify ${ref} || echo 0000000000000000000000000000000000000000)
${notice === 'stopped' ? '' : `    if git log -1 --format=%B ${ref} -- 2>/dev/null | grep -q '^reason=${STOPPED}'; then echo "copy ${goal} 0 0 same"; exit 0; fi
`}    tmp=$(mktemp -d); : > "$tmp/left"
    export GIT_INDEX_FILE="$tmp/index"
    trap 'rm -rf "$tmp"' EXIT
    cp "$own" "$GIT_INDEX_FILE" 2>/dev/null || git read-tree HEAD
    git add -A
    parent=$(git rev-parse HEAD)
    changed() { git -c core.quotepath=off diff --cached --name-only --diff-filter=d "$from" "$@" > "$tmp/names"; }
    drop() {
      while IFS= read -r f; do
        n=$(git cat-file -s ":$f" 2>/dev/null || echo 0)
        git reset -q "$from" -- ":(literal)$f"
        printf 'left ${goal} %s %s %s\\n' "$1" "$n" "$f" >> "$tmp/left"
        parent=$from
      done < "$2"
    }
    say() { cat "$tmp/left"; echo "copy ${goal} $(( $(date +%s) - t0 )) $2 $1"; }
    make() {
      tree=$(git write-tree)
      names=$(cut -d' ' -f5- "$tmp/left" | head -5 | tr -cd 'A-Za-z0-9._/\\n-' | tr '\\n' ' ')
      head=$(git -c user.name=HEAL -c user.email=heal@invalid commit-tree "$tree" -p "$parent" -m "checkpoint ${goal}" -m "reason=${reason}\${names:+, left out: $names}" -m "folder=$folder")
      size=$(git rev-list --objects --disk-usage "$head" --not "$start" "$from")
    }
    changed -- ${never}; drop login "$tmp/names"
    changed; tr '\\n' '\\0' < "$tmp/names" | xargs -0 grep -slE ${token} > "$tmp/hits" || true; drop token "$tmp/hits"
    if [ -n "$(git ${OWN_COMMITS} "$from..HEAD" \${main:+"^$main"} -- ${never})" ] || [ -n "$(git ${OWN_COMMITS} -G ${quote(tokenPattern())} "$from..HEAD" \${main:+"^$main"})" ]; then parent=$from; fi
    make
${notice ? '' : `    if [ "$tree" = "$(git rev-parse "$parent^{tree}")" ] && { [ "$parent" = "$start" ] || [ "$parent" = "$from" ]; }; then git update-ref -d ${ref}; say none 0; exit 0; fi
    if [ "$tree" = "$(git rev-parse -q --verify ${ref}^{tree})" ]; then say same 0; exit 0; fi
`}    if [ "$size" -gt ${limit} ]; then changed -- ${paths(p.hq.missionCopy.buildOutput)}; drop build "$tmp/names"; make; fi
    if [ "$size" -gt ${limit} ]; then
      changed; : > "$tmp/hits"
      while IFS= read -r f; do [ "$(git cat-file -s ":$f")" -le ${p.hq.missionCopy.fileMb * 2 ** 20} ] || printf '%s\\n' "$f" >> "$tmp/hits"; done < "$tmp/names"
      drop large "$tmp/hits"; make
    fi
    if [ "$size" -gt ${limit} ]; then say big "$size"; exit ${notice ? 1 : 0}; fi
    git update-ref ${ref} "$head"${notice === 'stopped' ? '' : ' "$was"'}${notice ? `
    git update-ref "refs/heads/park/${goal}/$(printf %.12s "$head")" "$head"` : ''}
    say saved "$size")`;
}

/** HQ's own notice in the file that the cloud's watch writes: every capsule reads it each second. A cloud's notice is never replaced or removed.
 *  `ack` first: the watch of a machine would tell HQ of a reclaim. */
export function tellServerScript(file: string, notice: { readonly noticeAt: string; readonly goneBy: string } | null): string {
  const ours = `grep -qs '"provider":"park"' ${file}`;
  if (!notice) return `[ ! -s ${file} ] || ! ${ours} || rm -f ${file} "$(dirname ${file})/ack"`;
  return `umask 077; mkdir -p "$(dirname ${file})" && { [ ! -s ${file} ] || ${ours}; } && : > "$(dirname ${file})/ack" && printf '%s' ${quote(JSON.stringify({ schema: 1, provider: 'park', noticeAt: notice.noticeAt, goneBy: notice.goneBy }))} > ${file}.park && mv ${file}.park ${file}`;
}
