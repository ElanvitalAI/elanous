/** SPOT-RETIRE-KEEPS-WORK: termination deletes the disk, and the ledgers do not know about work someone started over ssh.
 * Before a machine is terminated its guest is asked two things: is anything running, and is anything on no other disk.
 * SPOT-DELETE-ASKS-THE-DISK (12-24 02:32: three spots deleted with commits that existed nowhere else): the machine lifecycle was let past
 * these questions because «it already moved its work». It had not. Every door asks now, and work counts as moved only when HQ holds the
 * commits in its own repository. Three faces: observe = `checkpoint` and `keep-held` events, checkpoints/<host>.held.json · judge = the
 * guest's list against what HQ and GitHub hold · heal = taken again an hour later, and only then a person gets the list. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LEFTOVER_AWK } from '../worker/leftover-processes.js';
import { downloadPaths } from '../worker/spot-downloads.js';
import { takeLooseCommits } from './spot-loose-commits.js';
import type { SshPort } from '../kit/host-readiness/live.js';

/** A spot the guard rents and gives back by itself. A fixed machine that runs on a spot offer keeps its data like any fixed one, so ending it
 *  needs a yes. Older on-demand rows have no fixed flag. */
export const disposable = (w: { market: string; fixed?: boolean }): boolean => w.market === 'spot' && !w.fixed;

/** What HQ does with the answer. Absent = nothing is known to be safe, and every listed commit is taken. */
export interface KeepDoors {
  /** Those of the commits that HQ's repository or GitHub itself holds now. */
  held(shas: readonly string[]): ReadonlySet<string>;
  /** Puts the commits of the bundles under refs in HQ's repository and reads them back. A sentence = why it could not. */
  store(host: string, files: readonly string[], shas: readonly string[]): string | null;
  /** The earlier commits the bundles stand on that neither HQ nor GitHub has. */
  lacking?(files: readonly string[]): string[];
  /** Some commits of HQ's main line, newest first: what stands on one of them need not travel. */
  known?(): string[];
  /** Those of the objects, of any kind, that HQ's repository lacks. */
  absent?(ids: readonly string[]): string[];
  /** Takes the packs, reads back that every one of the objects is there and gives the commits a name. A sentence = why it could not. */
  take?(host: string, packs: readonly string[], ids: readonly string[], commits: readonly string[]): string | null;
}

/**
 * Work = a process ≥ 60 s old that descends from sshd, or whose current directory is inside a git work tree.
 * Not work: what a cut-off test left running (../worker/leftover-processes.ts), when RETIRE_LEFT_S says from what age; in a test's own folder from
 * RETIRE_TEST_S on, and that one is ended; from the same age on in the work folder of a run in RETIRE_CLOSED, those HQ has closed (it is not ended).
 * A host's residence runs goals inside one long-lived process, so its own row (active goals, heartbeat ≤ 60 s) is read as well.
 * Unsaved = changed files (ignored ones and logins left out), and every commit a work tree, branch, stash or copy of another machine's
 * branch names that origin's branches do not hold. Asked first (RETIRE_MODE=ask, commits only), then taken without what HQ says it has:
 * they become refs through a temporary index, so the work trees are not changed, then one bundle per repository.
 * An origin on this same disk saves nothing. A git error names its unread folder; other repositories are still checked.
 * Left out: a \`.git\` link whose repository is deleted, a pregate's own checkout of a pushed head,
 * and folders under .eln-discard (scripts/land/discard.sh has given them up). A temporary path or short history does not identify a test.
 */
export const RETIRE_CHECK = String.raw`set -u
export GIT_OPTIONAL_LOCKS=0 GIT_NO_LAZY_FETCH=1 GIT_AUTHOR_NAME=guardian GIT_AUTHOR_EMAIL=guardian@localhost GIT_COMMITTER_NAME=guardian GIT_COMMITTER_EMAIL=guardian@localhost
t=$(mktemp -d) || exit 1; trap 'rm -rf "$t"' EXIT
roots=${'$'}{RETIRE_ROOTS:-$HOME /tmp /var/tmp /mnt /data /srv}
bad() { echo "unread $1"; exit 1; }
lost() { echo "unread $1"; }
tmps=${'$'}{RETIRE_TMP:-}; [ -n "$tmps${'$'}{RETIRE_ROOTS:-}" ] || tmps="/tmp /var/tmp"
: > "$t/results"; : > "$t/downloads"; : > "$t/big"
for r in $roots; do [ -d "$r" ] && find "$r" -maxdepth 6 \( \( -name node_modules -o -name .eln-discard \) -prune \) -o \( -name .git -prune -print \) -o \( -name HEAD -type f -print \) 2>/dev/null; done > "$t/git"
while IFS= read -r g; do d=${'$'}{g%/*}; case $g in */HEAD) [ -d "$d/objects" ] && [ -d "$d/refs" ] || continue;; esac
  if [ "$g" = "$d/.git" ]; then
    for x in $tmps; do case "$d" in "$x"/*)
      [ -d "$g" ] && [ ! -L "$g" ] || continue
      # A whole one is told without starting a program: there can be thousands
      [ -r "$g" ] && [ -x "$g" ] && [ -r "$d" ] && [ -x "$d" ] && [ -e "$g/HEAD" ] && continue
      if ! ls -A "$g" > "$t/meta" || ! ls -A "$d" > "$t/entries" || [ ! -x "$g" ] || [ ! -x "$d" ]; then
        echo "unsafe $d" >> "$t/results"; continue 2
      fi
      for key in HEAD objects refs; do [ ! -e "$g/$key" ] && [ ! -L "$g/$key" ] || continue 2; done
      [ ! -s "$t/meta" ] || continue
      if [ "$(cat "$t/entries")" != .git ]; then
        printf 'sibling %s\nunread %s\n' "$d" "$d" >> "$t/results"
      else echo "empty-git $d" >> "$t/results"; fi
      continue 2;;
    esac; done
  fi
  # A broken nested repository must not resolve to its enclosing checkout.
  if [ -d "$g" ] && [ ! -L "$g" ]; then printf '%s\t%s\n' "$g" "$d"; continue; fi
  (cd "$d" 2>/dev/null && c=$(git rev-parse --git-common-dir 2>/dev/null) && cd "$c" 2>/dev/null && printf '%s\t%s\n' "$(pwd -P)" "$d") || { [ -d "$g" ] && printf '%s\t%s\n' "$g" "$d"; }; done < "$t/git" | sort -u > "$t/from"
cut -f1 "$t/from" | sort -u > "$t/found"
# LAST-LOOK-READS-WORK-NOT-TESTS (12-29: 2,834 repositories on one server, nearly all left by tests; about ten git calls for each, one after another, and
# no answer in the seven minutes HQ waits): one that tests made whole, by the rule of made_by_test below, with nothing uncommitted and no other work copy,
# holds no work. That is asked first, of many at a time, and only the others are read. Neither a path, origin spelling, nor a short history proves it.
# Whatever does not answer clearly is read in full.
par=$(getconf _NPROCESSORS_ONLN 2>/dev/null) || par=4
whole_test() {
  [ ! -e "$1/worktrees" ] || return 1
  git --git-dir="$1" log --all --format='%H|%P|%ae|%ce' 2>/dev/null > "$t/log.$2" || return 1
  h=$(awk -F '|' '{ if (!first) first = $1; if (($2 == "" && $3 !~ /[.]invalid$/) || $3 !~ /([.]invalid|@example[.](com|org|net))$/ || $4 !~ /([.]invalid|@example[.](com|org|net))$/) { bad = 1; exit } } END { if (!bad && NR) print first }' "$t/log.$2")
  rm -f "$t/log.$2"; [ -n "$h" ] || return 1
  w=$1; case $1 in */.git) w=${'$'}{1%/.git}; s=$(git -C "$w" status --porcelain 2>/dev/null) && [ -z "$s" ] || return 1;; esac
  # Its history is not read again, but a program may still work in it: the place stays on the list below.
  (cd "$w" 2>/dev/null && pwd -P) > "$t/place.$2" || return 1
  echo "test-made $h"
}
k=0; while IFS= read -r c; do k=$((k+1))
  { m=$(whole_test "$c" "$k") && echo "$m" > "$t/made.$k" || printf '%s\n' "$c" > "$t/read.$k"; } &
  [ $((k % par)) -ne 0 ] || wait; done < "$t/found"; wait
i=0; : > "$t/repos"; : > "$t/places"; while [ $i -lt $k ]; do i=$((i+1))
  if [ -s "$t/made.$i" ]; then IFS= read -r m < "$t/made.$i"; printf '%s\n' "$m" >> "$t/results"; IFS= read -r m < "$t/place.$i"; printf '%s\n' "$m" >> "$t/places"
  elif [ -s "$t/read.$i" ]; then IFS= read -r m < "$t/read.$i"; printf '%s\n' "$m" >> "$t/repos"; else bad 'repository list'; fi; done
: > "$t/trees"
while IFS= read -r c; do git --git-dir="$c" worktree list --porcelain > "$t/list" || continue; sed -n 's/^worktree //p' "$t/list" | grep -vxF -e "$HOME" >> "$t/trees"; done < "$t/repos"
{ cat "$t/trees"; grep -vxF -e "$HOME" "$t/places"; } > "$t/folders"
ps -eo pid=,ppid=,etimes=,comm= > "$t/ps" 2>/dev/null || exit 1
awk '{p[$1]=$2;e[$1]=$3;c[$1]=$4} END{for(i in p){if(e[i]<60||c[i]~/^sshd/)continue;q=p[i];n=0;while(q>1&&n++<40){if(c[q]~/^sshd/){print "work " c[i];break}q=p[q]}}}' "$t/ps" > "$t/work"
awk -v old="${'$'}{RETIRE_LEFT_S:-0}" '${LEFTOVER_AWK}' "$t/ps" > "$t/left"
awk '{print $1,$3,$4}' "$t/ps" | while read -r p s n; do d=$(readlink "/proc/$p/cwd" 2>/dev/null) && printf '%s\t%s\t%s\t%s\n' "$s" "$n" "$p" "$d"; done > "$t/allcwds"
awk -F '\t' '$1>=60{print substr($0,length($1)+2)}' "$t/allcwds" > "$t/cwds"
# FORGOTTEN-TEST-PROGRAMS (12-30: two apps that a scene had started kept one server for 8 hours): in a folder that only tests make, the family that no
# login holds is left over much sooner. Not while a check runs here: then somebody works over ssh, or another program stands in such a folder.
awk -v old="${'$'}{RETIRE_TEST_S:-0}" '${LEFTOVER_AWK}' "$t/ps" > "$t/young"
: > "$t/forgotten"
of_test() { q=$1/; for x in $roots; do case $q in "$x"/*) q=/${'$'}{q#"$x"/};; esac; done; case $q in */.universe/*|*/.elanous-test/*) ;; *) return 1;; esac; }
while IFS='	' read -r s n p d; do ! of_test "$d" || echo "$p"; done < "$t/allcwds" > "$t/intests"
[ -s "$t/work" ] || awk 'FILENAME==ARGV[1]{young[$0]=1;next} {if($0 in young)f[$0]=1;else check=1} END{if(!check)for(p in f)print p}' "$t/young" "$t/intests" > "$t/forgotten"
# A-CLOSED-RUN-HOLDS-NO-SERVER (12-31: two test commands of a run HQ had closed 14 hours before kept a leaving server): what stands in the work folder of
# such a run is left over at the same age, under the same conditions: no login above it or anywhere at work, and nothing young in such a folder.
of_closed() { case $1 in "$HOME"/fleet-work/*/*) ;; *) return 1;; esac; q=${'$'}{1#"$HOME"/fleet-work/}; case " ${'$'}{RETIRE_CLOSED:-} " in *" ${'$'}{q%%/*} "*) ;; *) return 1;; esac; }
while IFS='	' read -r s n p d; do ! of_closed "$d" || echo "$p"; done < "$t/allcwds" > "$t/inclosed"
[ -s "$t/work" ] || cat "$t/intests" "$t/inclosed" | awk 'FILENAME==ARGV[1]{young[$0]=1;next} {if($0 in young)f[$0]=1;else check=1} END{if(!check)for(p in f)print p}' "$t/young" - | grep -xF -f "$t/inclosed" >> "$t/left"
cat "$t/forgotten" >> "$t/left"
# Each folder and those above it are looked up, so thousands of places cost one pass
awk -F '\t' -v lo="$t/leftover" 'FILENAME==ARGV[1]{left[$0]=1;next} FILENAME==ARGV[2]{place[$0]=1;next} {n=$1;p=$2;d=substr($0,length($1)+length($2)+3);while(d!=""){if(d in place){if(p in left)print p > lo;else print "work " n;break}if(!sub(/\/[^\/]*$/,"",d))break}}' "$t/left" "$t/folders" "$t/cwds" >> "$t/work" || exit 1
db="$HOME/.elanous/nexus/worker-registry.sqlite"
if [ -e "$db" ]; then DB="$db" PATH="$PATH:$HOME/.bun/bin" bun -e '
  const { Database } = require("bun:sqlite"); const db = new Database(process.env.DB, { readonly: true });
  let n = 0;
  if (db.query("select 1 from sqlite_master where name = ?").get("workers"))
    for (const r of db.query("select updated_at, capabilities_json from workers where id like ?").all("residence:%"))
      if (Date.now() - Date.parse(r.updated_at) <= 60000) n += Number(JSON.parse(r.capabilities_json || "{}").active) || 0;
  if (n > 0) console.log("work residence:" + n);
  // The list was emptied a short while ago (worker-registry/mend.ts): who runs here is not in it yet.
  if (db.query("select 1 from sqlite_master where name = ?").get("worker_list_anew")) {
    const at = db.query("select max(at) at from worker_list_anew").get().at;
    if (at && Date.now() - Date.parse(at) < 900000) console.log("work worker-list-new-since " + at);
  }' >> "$t/work" || exit 1; fi
if [ -s "$t/work" ]; then sort -u "$t/work" | head -5; exit 0; fi
# What was left over, for the event: the program, its script and the age of the oldest. Of the command line only the plain file name of a script is
# read; an option, a value or a text given to the program may hold a key and is never passed on.
if [ -s "$t/leftover" ]; then sort -u "$t/leftover" | while read -r p; do
  s=$(tr '\n\0' ' \n' < "/proc/$p/cmdline" 2>/dev/null | sed -n '2,$p' | grep -v '^-' | grep -E '^([^ =:?&]*/)?[A-Za-z0-9._-]{1,60}[.](ts|mts|mjs|cjs|js|sh|py)$' | head -1)
  awk -v i="$p" -v s="${'$'}{s##*/}" '$1==i{print $4 "\t" s "\t" $3; exit}' "$t/ps"; done \
  | awk -F '\t' '{k=$1 "\t" $2;c[k]++;if($3>e[k])e[k]=$3} END{for(k in c){split(k,a,"\t");print "leftover " a[1] " " c[k] " (" (a[2]==""?"":a[2] ", ") "oldest " int(e[k]/3600) " h)"}}' | sort; fi
# Ended by its exact number, and only while it still stands in such a folder. What it left on the disk is read and saved below like everything else.
in_test() { d=$(readlink "/proc/$1/cwd" 2>/dev/null) && of_test "$d"; }
if [ -s "$t/forgotten" ] && [ "${'$'}{RETIRE_MODE:-take}" != ask ]; then
  while read -r p; do in_test "$p" && kill -TERM "$p" 2>/dev/null && echo "$p" >> "$t/ending"; done < "$t/forgotten"
  if [ -s "$t/ending" ]; then k=0; while [ $k -lt 5 ]; do k=$((k+1)); up=; while read -r p; do in_test "$p" && up=1; done < "$t/ending"; [ -n "$up" ] || break; sleep 1; done
    while read -r p; do how=TERM; ! in_test "$p" || { how=KILL; kill -KILL "$p" 2>/dev/null; }; echo "ended $p $how"; done < "$t/ending"; fi
fi
cat > "$t/in"; grep -E '^[0-9a-f]{40}$' "$t/in" | sort -u > "$t/have"; sed -n 's/^known //p' "$t/in" > "$t/known"
# One private index per copy. An ordinary ref sharing this tip always wins.
filter_downloads() {
  python3 - "$t" "$c" "$@" "$RETIRE_DOWNLOADS" <<'PY'
import json, os, re, subprocess, sys
tmp, repo, tip, work, patterns = sys.argv[1:]
patterns = patterns.split()
def git(*args, data=None):
    return subprocess.check_output(['git', '--git-dir='+repo, *args], input=data)
names = {}
for line in open(tmp+'/allnamed'):
    sha, name = line.rstrip('\n').split(' ', 1)
    names.setdefault(sha, []).append(name)
def ours(sha):
    return sha in names and all(re.match('refs/elanous-(checkpoint|resume)/', n) for n in names[sha])
def lean(tip):
    raw = git('cat-file', 'commit', tip)
    headers = raw.split(b'\n\n', 1)[0]
    parents = re.findall(rb'^parent (\w+)$', headers, re.M)
    if len(parents) != 1:
        return tip, None
    parent = parents[0].decode()
    base = kept = parent
    # A note stands on its checkpoint. Left on the full one it would bring every download along.
    if not work and ours(parent):
        kept, below = lean(parent)
        base = below or base
    changes = git('diff-tree', '-r', '--no-renames', '--raw', '-z', '--no-abbrev', '--diff-filter=A', base, tip, '--', *patterns).split(b'\0')
    tracked = set()
    if work and len(changes) > 1:
        tracked = set(subprocess.check_output(['git', '-C', work, 'ls-files', '-z', '--', *patterns]).split(b'\0'))
    files = []
    for meta, path in zip(changes[::2], changes[1::2]):
        mode, blob = meta.split()[1], meta.split()[3]
        if mode.startswith(b'100') and path not in tracked:
            files.append(dict(path=path.decode(), blob=blob.decode()))
    if not files and kept == parent:
        return tip, base
    tree = git('rev-parse', tip+'^{tree}').strip()
    if files:
        sizes = git('cat-file', '--batch-check=%(objectsize)', data=b''.join(f['blob'].encode()+b'\n' for f in files)).splitlines()
        for i, f in enumerate(files):
            f['size'] = int(sizes[i])
        os.environ['GIT_INDEX_FILE'] = tmp+'/copy'
        git('read-tree', tip)
        git('update-index', '-z', '--index-info', data=b''.join(b'0 '+b'0'*40+b'\t'+f['path'].encode()+b'\0' for f in files))
        tree = git('write-tree').strip()
    rest = raw.split(b'\n', 1)[1].replace(b'parent '+parents[0], b'parent '+kept.encode(), 1)
    copy = git('hash-object', '-w', '-t', 'commit', '--stdin', data=b'tree '+tree+b'\n'+rest).strip().decode()
    row = json.dumps(dict(original=tip, copy=copy, files=files))
    if row+'\n' not in open(tmp+'/downloads'):
        with open(tmp+'/downloads', 'a') as out:
            print(row, file=out)
    return copy, base
tip = lean(tip)[0]
print(tip)
PY
}
# A history that begins with an author at «….invalid» was made by a test, with a copy of the whole source in it. Tests that were cut off leave
# it behind: 12-27 four such copies of 188 MB kept idle machines for hours. It is named and not taken, but only when EVERY commit in it is by an
# address nobody can have (RFC 2606). One commit by a person on top, or a file not committed yet, and it is saved like any other work.
made_by_test() {
  { echo "$1"; cat "$t/saved"; } > "$t/madeask"
  git --git-dir="$c" rev-list --max-parents=0 --format=%ae --stdin < "$t/madeask" 2>/dev/null | grep -v '^commit ' > "$t/roots" && [ -s "$t/roots" ] && ! grep -qvE '\.invalid$' "$t/roots" || return 1
  git --git-dir="$c" rev-list --format='%ae%n%ce' --stdin < "$t/madeask" 2>/dev/null | grep -v '^commit ' > "$t/authors" && ! grep -qvE '\.invalid$|@example\.(com|org|net)$' "$t/authors"
}
# PACKAGES-PUT-ASIDE-ARE-NOT-WORK (12-31: 900 MB of them kept two leaving servers): a folder beside node_modules, named after it, is known by what it
# holds: packages only, each with its package.json, no repository, no loose file and no file later than its own package (an hour for what an
# installer adds; what node-gyp builds in a package may be later). What an installer puts beside them (.bin, .cache, its lock) is known by its time too, an
# hour after the youngest package: a name proves nothing. One file that somebody wrote there, and the whole folder is work.
put_aside() {
  l="$t/aside.$2"
  [ -e "$(dirname "$1")/node_modules" ] && [ -d "$1" ] && [ ! -L "$1" ] || return 1
  (cd "$1" && [ -z "$(find . -name .git -print | head -1)" ] && ls -A > "$l" || exit 1
  while IFS= read -r e; do case $e in .bin|.cache|.package-lock.json|.yarn-integrity|.modules.yaml|.elanous-bun-lock.sha256) continue;; @*) set -- "$e"/*;; *) set -- "$e";; esac
    for p; do [ -d "$p" ] && [ -f "$p/package.json" ] || exit 1; done; done < "$l"
  find . -type f -printf '%Ts %P\n' > "$l" && awk '{t=$1;p=substr($0,length($1)+2);if(p!~/\//||p~/^[.]/){if(t>o)o=t;next}q="";r=p;while((i=index(r,"/node_modules/"))>0){q=q substr(r,1,i+13);r=substr(r,i+14)}
    split(r,a,"/");g=q (a[1]~/^@/?a[1] "/" a[2]:a[1]);f=substr(p,length(g)+2);if(f=="package.json"){b[g]=t;if(t>y)y=t}if(f=="binding.gyp")m[g]=1;T[p]=t;G[p]=g;s=index(p,"/build/");B[p]=s?substr(p,1,s-1):""}
    END{if(o-y>3600)exit 1;for(p in T)if(!(B[p]!=""&&(B[p] in m))&&(!(G[p] in b)||T[p]-b[G[p]]>3600))exit 1}' "$l")
}
# The changed files of one work copy as a commit: «made <commit> <folder>», «unread <folder>», or nothing when it holds no change.
snap() {
  w=$1
  # One work tree that cannot be read is named; the others of the same repository are still taken
  if [ "$(git -C "$w" rev-parse --is-inside-work-tree 2>/dev/null)" != true ]; then
    [ ! -e "$w/.git" ] || { [ "$w/.git" = "$c" ] && [ "$(git --git-dir="$c" config --bool core.bare)" = true ]; } || lost "$w"
    return   # a bare or deleted repository
  fi
  [ ! -e "$(dirname "$w")/fetch-head.raw" ] || return
  s=$(git -C "$w" status --porcelain) || { lost "$w"; return; }
  [ -n "$s" ] || return
  h=$(git -C "$w" rev-parse HEAD) || { lost "$w"; return; }
  ix=$2; set --; printf '%s\n' "$s" | sed -n 's#^?? \(.*node_modules[.][^/"]*\)/$#\1#p' > "$ix.aside"
  while IFS= read -r p; do put_aside "$w/$p" "${'$'}{ix##*.}" && { set -- "$@" ":(exclude,top,literal)$p"; echo "aside $w/$p" >> "$t/results"; }; done < "$ix.aside"
  rm -f "$ix" "$ix.aside"; cp "$(git -C "$w" rev-parse --path-format=absolute --git-path index)" "$ix" || { lost "$w"; return; }
  GIT_INDEX_FILE="$ix" git -C "$w" add -A -- . ':(exclude,glob)**/.env*' ':(exclude,glob)**/auth*.json' ':(exclude,glob)**/*credential*.json' ':(exclude,glob)**/*.pem' ':(exclude,glob)**/*.key' ':(exclude,glob)**/.worktrees/**' ':(exclude,glob)**/.elanous-test/worktrees/**' "$@" 2>/dev/null || { lost "$w"; return; }
  tree=$(GIT_INDEX_FILE="$ix" git -C "$w" write-tree) || { lost "$w"; return; }
  [ "$tree" != "$(git -C "$w" rev-parse "$h^{tree}")" ] || return
  h=$(git -C "$w" commit-tree "$tree" -p "$h" -m "checkpoint $w") || { lost "$w"; return; }
  echo "made $h $w"
}
n=0; r=0
while IFS= read -r c; do
  r=$((r+1)); refs=
  (
  trap 'for ref in $refs; do git --git-dir="$c" update-ref -d "$ref"; done' EXIT
  # What origin's branches hold is saved, unless origin is a folder of this same disk
  u=$(git --git-dir="$c" config remote.origin.url || echo /); u=${'$'}{u#file://}; from=--remotes=origin
  case $u in /*) for x in $roots; do case $u in /|"$x"/*) from=;; esac; done;; *://*) ;; *) case ${'$'}{u%%/*} in *:*) ;; *) from=;; esac;; esac
  git --git-dir="$c" worktree list --porcelain > "$t/list" || bad "$c"; sed -n 's/^worktree //p' "$t/list" > "$t/w"
  git --git-dir="$c" for-each-ref --format='%(objectname) %(refname)' > "$t/refs" || bad "$c"
  { cat "$t/refs"; awk '/^worktree /{w=substr($0,10)} /^HEAD /{if($2!~/^0+$/)print $2, w}' "$t/list"; } > "$t/allnamed"
  cut -d' ' -f1 "$t/allnamed" | git --git-dir="$c" cat-file --batch-check='%(objectname) %(objecttype)' > "$t/types" 2> "$t/err" || bad "$c"
  # «missing» is also what a damaged pack or object says, but then git complains: only a borrowed folder that is gone may be named here
  ! grep -qvE 'does not exist; check|unable to normalize alternate|lazy fetching disabled' "$t/err" || bad "$c"
  [ "$(wc -l < "$t/allnamed")" = "$(wc -l < "$t/types")" ] || bad "$c"
  paste "$t/types" "$t/allnamed" | awk '$2=="missing"{print "gone " $1}'
  paste "$t/types" "$t/allnamed" | awk '$2=="commit" && $4!~/^refs\/(remotes\/origin|prefetch|tags|op-keep)\//{print $3, $4}' > "$t/named"
  # What origin's branches hold, by commit: a ref whose object is gone must not reach rev-list, and thousands do not fit a command line
  : > "$t/saved"; [ -z "$from" ] || paste "$t/types" "$t/allnamed" | awk '$2=="commit" && $4~/^refs\/remotes\/origin\//{print "^" $3}' | sort -u > "$t/saved"
  # HQ-HOLDS-MAIN (12-31: a checkout whose origin is a folder here would have brought 50,000 commits, 492 MB, for 3 of its own): what stands on a commit of
  # HQ's own main line is saved, whatever this repository calls its origin.
  [ ! -s "$t/known" ] || git --git-dir="$c" cat-file --batch-check='%(objectname) %(objecttype)' < "$t/known" 2>/dev/null | awk '$2=="commit"{print "^" $1}' >> "$t/saved"
  cut -d' ' -f1 "$t/named" | sort -u > "$t/tips"
  if [ -s "$t/tips" ] && [ -s "$t/saved" ]; then cat "$t/tips" "$t/saved" > "$t/ask"; git --git-dir="$c" rev-list --stdin < "$t/ask" > "$t/new" || bad "$c"; sort -u "$t/new" | comm -12 - "$t/tips" > "$t/only"; else cp "$t/tips" "$t/only"; fi
  if [ "${'$'}{RETIRE_MODE:-take}" = ask ]; then sed 's/^/tip /' "$t/only"; exit 0; fi
  comm -23 "$t/only" "$t/have" > "$t/take"; comm -12 "$t/only" "$t/have" | sed 's/^/^/' | cat - "$t/saved" > "$t/not"
  while IFS= read -r h; do if made_by_test "$h"; then echo "test-made $h"; continue; fi
    n=$((n+1)); ref="refs/elanous/checkpoint/$r.$n-$(awk -v h="$h" '$1==h{sub(/^[^ ]+ /,"");print;exit}' "$t/named" | sed 's#^refs/heads/##; s#.*/worktrees/##' | tr -c 'A-Za-z0-9_\n-' _ | cut -c1-80)"
    if awk -v h="$h" '$1==h {if ($2 !~ /^refs\/elanous-(checkpoint|resume)\//) exit 1; seen=1} END {if (!seen) exit 1}' "$t/allnamed"; then
      h=$(filter_downloads "$h" "") || { echo "unsafe $c"; exit 1; }
    fi
    git --git-dir="$c" update-ref "$ref" "$h" || bad "$c"; refs="$refs $ref"; echo "kept $h"; done < "$t/take"
  # Each copy with its own index, as many at a time as there are cores: one after another 154 copies took 103 s.
  k=0; while IFS= read -r w; do k=$((k+1)); snap "$w" "$t/index.$k" > "$t/snap.$k" & [ $((k % par)) -ne 0 ] || wait; done < "$t/w"; wait
  i=0; while [ $i -lt $k ]; do i=$((i+1))
    case $(cat "$t/snap.$i") in 'unread '*) cat "$t/snap.$i"; continue;; 'made '*) ;; *) rm -f "$t/snap.$i" "$t/index.$i"; continue;; esac
    s=$(cat "$t/snap.$i"); s=${'$'}{s#made }; h=${'$'}{s%% *}; w=${'$'}{s#* }; rm -f "$t/snap.$i" "$t/index.$i"
    h=$(filter_downloads "$h" "$w") || { echo "unsafe $w"; exit 1; }
    n=$((n+1)); ref="refs/elanous/checkpoint/$r.$n-$(basename "$w" | tr -c 'A-Za-z0-9_\n-' _)"
    git --git-dir="$c" update-ref "$ref" "$h" || { lost "$w"; continue; }; refs="$refs $ref"; echo "kept $h"
  done
  ok=0; [ -z "$refs" ] || git --git-dir="$c" bundle create -q "$t/$r.bundle" --stdin $refs < "$t/not" || ok=1
  if [ -n "$refs" ]; then
    git --git-dir="$c" rev-list --objects --stdin $refs < "$t/not" | git --git-dir="$c" cat-file --batch-check='%(objectsize) %(objecttype) %(rest)' | awk '$2=="blob"' | sort -rn | head -5 >> "$t/big"
  fi
  [ $ok = 0 ] || bad "$c"
  [ -z "$refs" ] || echo "from $(wc -c < "$t/$r.bundle") $c"
  ) > "$t/out.$r" || {
    grep -q '^unsafe ' "$t/out.$r" && exit 1
    rm -f "$t/$r.bundle"
    # The repository itself cannot be read: every folder that belongs to it holds something only its own files show
    { awk -F '\t' -v c="$c" '$1==c{print $2}' "$t/from"
      for x in "$c"/worktrees/*/gitdir; do [ -f "$x" ] && (cd "$(dirname "$x")" && cd "$(dirname "$(cat gitdir)")" 2>/dev/null && pwd -P); done; } | sort -u | sed 's/^/unread /' > "$t/out.$r"
    [ -s "$t/out.$r" ] || echo "unread $c" > "$t/out.$r"
  }
  cat "$t/out.$r" >> "$t/results"
done < "$t/repos"
cat "$t/results" 2>/dev/null || :
[ "${'$'}{RETIRE_MODE:-take}" = ask ] && { echo asked; exit 0; }
n=$(grep -c '^kept ' "$t/results" 2>/dev/null || :); digest=$(sha256sum "$t/downloads") || exit 1
echo "saved ${'$'}{n:-0} ${'$'}{digest%% *}"
printf '%s' "${'$'}{RETIRE_ARCHIVE:-}" | base64 -d > "$t/archive-allowed" || exit 1
while IFS= read -r line; do
  case $line in 'unread '*) c=${'$'}{line#unread };; *) continue;; esac
  grep -Fx "sibling $c" "$t/results" >/dev/null || grep -Fx -- "$c" "$t/archive-allowed" >/dev/null || continue
  case $c in /*) ;; *) exit 1;; esac
  # Named from its own parent: under a .worktrees folder the exclusions would match the way there and leave an empty archive
  a="$t/archive.$(printf '%s' "$c" | sha256sum | cut -c1-64).tar"
  tar -cf "$a" --exclude='*/.env*' --exclude='*/auth*.json' --exclude='*/*credential*.json' --exclude='*/*.pem' --exclude='*/*.key' --exclude='*/.worktrees' --exclude='*/.elanous-test/worktrees' --exclude='*/node_modules' -C "$(dirname "$c")" -- "$(basename "$c")" && [ -n "$(tar -tf "$a" | head -1)" ] || { rm -f "$a"; continue; }
  find "$c" -type f -printf '%s file %p\n' | sort -rn | head -5 >> "$t/big"
  printf '%s' "$c" | base64 | tr -d '\n' > "$a.path"
done < "$t/results"
find "$t" -maxdepth 1 \( -name '*.bundle' -o -name 'archive.*.tar' \) -type f > "$t/files"
size=$(wc -c < "$t/downloads"); while IFS= read -r f; do size=$((size + $(wc -c < "$f"))); done < "$t/files"
[ "$size" -le "${'$'}{RETIRE_MAX:-0}" ] || { echo "large $size"; sort -rn "$t/big" | head -5 | sed 's/^/largest /'; exit 0; }
if [ -s "$t/downloads" ]; then echo "downloads $(base64 < "$t/downloads" | tr -d '\n')"; fi
while IFS= read -r f; do
  sha=$(sha256sum "$f" | cut -c1-64); body=$(base64 < "$f" | tr -d '\n')
  case $f in *.bundle) echo "bundle $sha $body";; *) echo "archive $sha $(cat "$f.path") $body";; esac
done < "$t/files"
`;

/** COMMITS-COME-FROM-THE-SERVER (12-31: a server stayed 14 hours because its work stood on a commit that only a folder beside it had). Two steps, because
 *  a whole history was too large where HQ lacked 3 KB of it (12-31: 2 objects of 46,661). `list`: «repo <folder>», «want <commit>» and «known <commit>» in,
 *  and for each folder with a wanted commit the names of all it stands on out. `send`: «repo <folder>» with an «object <name>» for each that HQ lacks in,
 *  one pack for each folder out. Nothing in the folders is changed. */
export const BRING_COMMITS = String.raw`set -u
export GIT_OPTIONAL_LOCKS=0 GIT_NO_LAZY_FETCH=1
t=$(mktemp -d) || exit 1; trap 'rm -rf "$t"' EXIT
cat > "$t/in"
if [ "$RETIRE_STEP" = list ]; then
  sed -n 's/^want //p' "$t/in" > "$t/want"; sed -n 's/^known //p' "$t/in" > "$t/known"; : > "$t/got"
  sed -n 's/^repo //p' "$t/in" | while IFS= read -r c; do
    git --git-dir="$c" cat-file --batch-check='%(objectname) %(objecttype)' < "$t/want" 2>/dev/null | awk '$2=="commit"{print $1}' | grep -vxF -f "$t/got" > "$t/here"
    [ -s "$t/here" ] || continue
    git --git-dir="$c" cat-file --batch-check='%(objectname) %(objecttype)' < "$t/known" 2>/dev/null | awk '$2=="commit"{print "^" $1}' | cat "$t/here" - > "$t/ask"
    git --git-dir="$c" rev-list --objects --no-object-names --stdin < "$t/ask" > "$t/all" || exit 1
    cat "$t/here" >> "$t/got"; echo "repo $c"; sed 's/^/object /' "$t/all"; done || exit 1
  echo listed; exit 0
fi
awk -v t="$t" '/^repo /{n++;print substr($0,6) > (t "/repos")} /^object [0-9a-f]+$/{print $2 > (t "/" n ".ids")}' "$t/in"
n=0; sum=0; while IFS= read -r c; do n=$((n+1)); git --git-dir="$c" pack-objects -q --stdout < "$t/$n.ids" > "$t/$n.pack" || exit 1
  sum=$((sum + $(wc -c < "$t/$n.pack"))); done < "$t/repos"
[ "$sum" -le "$RETIRE_MAX" ] || { echo "large $sum"; exit 0; }
i=0; while [ $i -lt $n ]; do i=$((i+1)); echo "pack $(sha256sum "$t/$i.pack" | cut -c1-64) $(base64 < "$t/$i.pack" | tr -d '\n')"; done
echo sent
`;

/** Brings what HQ lacks of these commits and all they stand on, and names them there. The answer is the files that came, or null: then the server stays. */
async function bringCommits(ssh: SshPort, host: string, limit: { maxCheckpointMb: number; timeoutS: number }, doors: KeepDoors, repos: readonly string[], lack: readonly string[], known: string, keep: (rows: string[][], ending: string) => string[] | null): Promise<string[] | null> {
  if (!doors.absent || !doors.take) return null;
  const step = async (name: 'list' | 'send', input: string) => {
    const r = await ssh(host, `RETIRE_STEP=${name} RETIRE_MAX=${limit.maxCheckpointMb * 1024 * 1024}\n${BRING_COMMITS}`, limit.timeoutS * 1000, input), lines = r.stdout.split('\n');
    return r.status === 0 && lines.includes(name === 'list' ? 'listed' : 'sent') ? lines : null;
  };
  const listed = await step('list', [...repos.map(c => `repo ${c}`), ...lack.map(h => `want ${h}`)].join('\n') + '\n' + known);
  if (!listed) return null;
  const all: { repo: string; ids: string[] }[] = [];
  for (const l of listed) if (l.startsWith('repo ')) all.push({ repo: l.slice(5), ids: [] }); else if (/^object [0-9a-f]{40}$/.test(l)) all.at(-1)?.ids.push(l.slice(7));
  const absent = new Set(doors.absent(all.flatMap(a => a.ids))), send = all.map(a => ({ ...a, ids: a.ids.filter(id => absent.has(id)) })).filter(a => a.ids.length);
  let files: string[] | null = [];
  if (send.length) {
    const sent = await step('send', send.flatMap(a => [`repo ${a.repo}`, ...a.ids.map(id => `object ${id}`)]).join('\n') + '\n');
    files = sent && keep(sent.filter(l => l.startsWith('pack ')).map(l => l.split(' ')), 'pack');
  }
  return files && !doors.take(host, files, all.flatMap(a => a.ids), lack) ? files : null;
}

/** How the answer begins when the machine is simply at work: nothing is unsaved then. */
export const OTHER_WORK = 'work running outside the ledgers: ';
/** left = what could not be taken, for a person: folder and size. Absent on a machine that is simply at work. */
export type RetireCheck = { hold: string; left?: string[]; unread?: string[] } | { saved: number; files: string[]; archives?: { folder: string; file: string }[] };

/** Ask the guest. Work, an unread answer or a checkpoint that did not arrive whole keeps the machine, with the reason. */
export async function checkBeforeRetire(ssh: SshPort, host: string, dir: string, limit: { maxCheckpointMb: number; timeoutS: number; leftoverH?: number; testLeftoverH?: number; closedRuns?: () => readonly string[]; downloads?: () => string[] }, doors?: KeepDoors, archive: readonly string[] = [], event?: KeepDeps['event']): Promise<RetireCheck> {
  // HQ's own record of what it has closed. Not read = no run is closed.
  let closed: readonly string[] = [];
  try { closed = (limit.closedRuns?.() ?? []).filter(id => /^[\w.-]{1,64}$/.test(id)).slice(-1000); } catch { /* every run counts as open */ } // not-policy: what fits one command line, the newest
  const ask = async (vars: string, input = ''): Promise<{ lines: string[]; out: string } | { hold: string; left?: string[] }> => {
    const r = await ssh(host, `${vars}\nRETIRE_LEFT_S=${Math.round((limit.leftoverH ?? 0) * 3600)} RETIRE_TEST_S=${Math.round((limit.testLeftoverH ?? 0) * 3600)} RETIRE_CLOSED='${closed.join(' ')}'\n${RETIRE_CHECK}`, limit.timeoutS * 1000, input), lines = r.stdout.split('\n');
    const unread = lines.filter(l => l.startsWith('unread ')).map(l => l.slice(7));
    if (r.status !== 0) return { hold: `unsaved work could not be read (exit ${r.status ?? 'timeout'})`, left: unread.length ? unread : ['no answer from the machine'] };
    const work = lines.filter(l => l.startsWith('work ')).map(l => l.slice(5));
    return work.length ? { hold: `${OTHER_WORK}${work.join(', ')}` } : { lines, out: r.stdout };
  };
  let downloads: string;
  // Read now and not at import: an install without the list still loads this file, and only the machine stays.
  try { downloads = (limit.downloads ?? downloadPaths)().join(' '); }
  catch (e) { return { hold: `the list of downloads could not be read (${String(e).slice(0, 160)})`, left: ['nothing was asked of the machine'] }; }
  let have: string[] = [];
  const known = (doors?.known?.() ?? []).map(h => `known ${h}\n`).join('');
  if (doors) {
    const first = await ask('RETIRE_MODE=ask', known);
    if ('hold' in first) return first;
    if (!/^asked$/m.test(first.out)) return { hold: 'unsaved work could not be read (no answer)', left: ['no answer from the machine'] };
    const tips = first.lines.filter(l => /^tip [0-9a-f]{40}$/.test(l)).map(l => l.slice(4));
    have = tips.length ? [...doors.held(tips)] : [];
  }
  const allowed = Buffer.from(archive.join('\n') + (archive.length ? '\n' : '')).toString('base64');
  const r = await ask(`RETIRE_MAX=${limit.maxCheckpointMb * 1024 * 1024} RETIRE_ARCHIVE=${allowed} RETIRE_DOWNLOADS='${downloads}'`, have.join('\n') + '\n' + known);
  if ('hold' in r) return r;
  const receipt = /^saved (\d+)(?: ([a-f0-9]{64}))?$/m.exec(r.out);
  const saved = Number(receipt?.[1] ?? NaN);
  const rows = (kind: string) => r.lines.filter(l => l.startsWith(kind + ' ')).map(l => l.slice(kind.length + 1));
  if (rows('leftover').length) event?.({ kind: 'leftover-not-work', host, processes: rows('leftover').slice(0, 20) }); // not-policy: how many names one event carries
  if (rows('ended').length) event?.({ kind: 'forgotten-test-program-ended', host, processes: rows('ended').slice(0, 20) }); // not-policy: how many names one event carries
  for (const folder of rows('empty-git')) event?.({ kind: 'empty-git', host, folder });
  if (rows('aside').length) event?.({ kind: 'packages-not-work', host, folders: rows('aside').slice(0, 20) }); // not-policy: how many names one event carries
  if (rows('test-made').length) event?.({ kind: 'test-made-left', host, commits: rows('test-made').slice(0, 20) }); // not-policy: how many names one event carries
  const unread = r.lines.filter(l => l.startsWith('unread ')).map(l => l.slice(7));
  if (rows('unsafe').length) return { hold: 'cannot inspect git folder', left: [...rows('unsafe'), ...unread] };
  if (!Number.isInteger(saved)) return { hold: 'unsaved work could not be read (no answer)', left: [...unread, 'no answer from the machine'] };
  // A later delivery failure must not hide folders already reported unread by the guest.
  const left = [...unread, ...r.lines.flatMap(l => { const m = /^from (\d+) (.+)$/.exec(l); return m ? [`${m[2]} (${Math.ceil(Number(m[1]) / 1024)} KB)`] : []; })];
  const large = /^large (\d+)$/m.exec(r.out)?.[1];
  // The guest sends no checkpoint bodies at all when their combined size exceeds the limit.
  if (large) return { hold: `checkpoint of ${saved} work trees is too large (${large} bytes)`, left: [...rows('largest'), ...left], unread };
  const bundles = r.lines.filter(l => l.startsWith('bundle ')).map(l => l.split(' '));
  if (saved && !bundles.length) return { hold: `checkpoint of ${saved} work trees did not arrive`, left };
  const keep = (rows: string[][], ending = 'bundle'): string[] | null => {
    const out: string[] = [];
    for (const [, sha, body] of rows) {
      const bytes = Buffer.from(body ?? '', 'base64');
      if (createHash('sha256').update(bytes).digest('hex') !== sha) return null;
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `${sha!.slice(0, 16)}.${ending}`);
      writeFileSync(`${file}.tmp`, bytes, { mode: 0o600 }); renameSync(`${file}.tmp`, file);
      out.push(file);
    }
    return out;
  };
  const taken = keep(bundles);
  if (!taken) return { hold: `checkpoint of ${saved} work trees arrived damaged`, left };
  let files = taken;
  if (bundles.length !== rows('from').length) return { hold: 'incomplete checkpoint delivery', left };
  const manifest = Buffer.from(rows('downloads')[0] ?? '', 'base64');
  const digest = receipt?.[2];
  if (!digest || createHash('sha256').update(manifest).digest('hex') !== digest)
    return { hold: 'download list missing or damaged', left };
  if (manifest.length) {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, digest + '.downloads.jsonl');
    writeFileSync(file + '.tmp', manifest, { mode: 0o600 }); renameSync(file + '.tmp', file);
    if (!readFileSync(file).equals(manifest)) return { hold: 'download list unreadable at HQ', left };
    event?.({ kind: 'downloads-listed', host, file });
  }
  const shas = r.lines.filter(l => /^kept [0-9a-f]{40}$/.test(l)).map(l => l.slice(5));
  if (doors && saved) {
    if (shas.length !== saved) return { hold: `HQ was told of ${shas.length} commits, not ${saved}`, left };
    const lack = doors.lacking?.(files) ?? [];
    if (lack.length) {
      const brought = await bringCommits(ssh, host, limit, doors, rows('from').map(l => l.slice(l.indexOf(' ') + 1)), lack, known, keep);
      if (brought) event?.({ kind: 'earlier-commits-brought', host, commits: lack.slice(0, 20), files: brought }); // not-policy: how many names one event carries
    }
    const why = doors.store(host, files, [...shas, ...lack]);   // one that was asked for is there under its own number, or the server stays
    if (why) return { hold: `HQ does not hold what it took: ${why}`, left };
  }
  const archives: { folder: string; file: string }[] = [];
  for (const line of r.lines.filter(l => l.startsWith('archive '))) {
    const parts = line.split(' '), [, sha, path, body] = parts;
    const folder = Buffer.from(path ?? '', 'base64').toString('utf8');
    const bytes = Buffer.from(body ?? '', 'base64');
    if (parts.length !== 4 || !unread.includes(folder) || (!archive.includes(folder) && !rows('sibling').includes(folder)) || archives.some(a => a.folder === folder)
      || !/^[0-9a-f]{64}$/.test(sha ?? '') || createHash('sha256').update(bytes).digest('hex') !== sha)
      return { hold: 'unread archive arrived damaged', left: unread, unread };
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${sha!.slice(0, 16)}.tar`);
    writeFileSync(`${file}.tmp`, bytes, { mode: 0o600 }); renameSync(`${file}.tmp`, file);
    const list = spawnSync('tar', ['-tf', file], { encoding: 'utf8', timeout: 60_000, maxBuffer: 1 << 28 });   // not-policy: one read of a local file
    if (bytes.length > limit.maxCheckpointMb * 1024 * 1024 || list.status !== 0 || !list.stdout.trim()
      || createHash('sha256').update(readFileSync(file)).digest('hex') !== sha)
      return { hold: 'unread archive could not be checked at HQ', left: unread, unread };
    archives.push({ folder, file });
  }
  if (unread.some(folder => !archives.some(a => a.folder === folder)))
    return { hold: 'unsaved work could not be read', left: unread, unread };
  return { saved, files, ...(archives.length ? { archives } : {}) };
}

/** HQ's side over its one repository. A commit is held when its object is here or GitHub names it now; what is taken goes under
 *  refs/op-keep/spot/<last 8 of the name>/ and is read back. It is never pushed: unsaved files may hold a secret. */
export function keepDoors(repo: () => string, now: () => Date = () => new Date(), callMs = 120_000): KeepDoors { // not-policy: the limit of one git call
  const git = (args: string[], input?: string | Buffer) => {
    const r = spawnSync('git', ['--git-dir=' + repo(), ...args], { encoding: 'utf8', input, timeout: callMs, maxBuffer: 1 << 28, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });   // not-policy: one git call
    // A call that was cut off says nothing itself (12-30: two servers waited an hour each for «could not be read»).
    const cut = r.status === null && ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' || r.signal === 'SIGTERM');
    return { ok: r.status === 0, out: r.stdout ?? '', err: cut ? `cut off after ${Math.round(callMs / 1000)} s` : (r.stderr ?? '').trim().split('\n').at(-1) ?? '' };
  };
  const here = (shas: readonly string[]) => {
    const r = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], shas.join('\n') + '\n');
    return new Set(r.ok ? r.out.split('\n').flatMap(l => l.endsWith(' commit') ? [l.slice(0, 40)] : []) : []);
  };
  // A bundle stands on commits GitHub has; HQ fetches the ones it lacks before it takes the rest.
  const need = (file: string) => { const all = readFileSync(file); return all.subarray(0, all.indexOf('\n\n')).toString('latin1').split('\n').flatMap(l => /^-([0-9a-f]{40})/.exec(l)?.[1] ?? []); };
  const lacks = (shas: readonly string[]) => { const have = here(shas); return shas.filter(s => !have.has(s)); };
  const fetchAll = (shas: readonly string[]) => git(['fetch', '-q', '--no-tags', '--refmap=', 'origin', ...shas]);
  const absent = (ids: readonly string[]) => {
    const r = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], ids.join('\n') + '\n'), have = new Set(r.ok ? r.out.split('\n').flatMap(l => / (?:commit|tree|blob|tag)$/.test(l) ? [l.slice(0, 40)] : []) : []);
    return ids.filter(id => !have.has(id));
  };
  const stamp = () => now().toISOString().slice(0, 16).replace(/[^0-9]/g, '');
  return {
    absent,
    take(host, packs, ids, commits) {
      for (const file of packs) { const r = git(['unpack-objects', '-q'], readFileSync(file)); if (!r.ok) return `a pack could not be read (${r.err})`; }
      const lost = absent([...ids, ...commits]).length;
      if (lost) return `${lost} of ${ids.length} objects are not at HQ`;
      for (const c of commits) { const r = git(['update-ref', `refs/op-keep/spot/${host.slice(-8)}/${stamp()}-earlier-${c}`, c]); if (!r.ok) return r.err; }
      return null;
    },
    lacking(files) {
      const lack = lacks([...new Set(files.flatMap(need))]);
      if (!lack.length || fetchAll(lack).ok) return [];
      for (const s of lack) fetchAll([s]);   // one that nobody has stops the whole call
      return lacks(lack);
    },
    known: () => git(['rev-list', '--first-parent', '--max-count=4000', 'refs/remotes/origin/main']).out.split('\n').filter((s, i) => s && i % 100 === 0), // not-policy: one in a hundred is near enough to keep a bundle small
    held(shas) {
      const out = here(shas);
      if (shas.every(s => out.has(s))) return out;
      const want = new Set(shas);
      for (const l of git(['ls-remote', 'origin']).out.split('\n')) if (want.has(l.slice(0, 40))) out.add(l.slice(0, 40));
      return out;
    },
    store(host, files, shas) {
      const at = stamp();
      for (const file of files) {
        // HQ prunes by default (12-25): each bundle then took away the names the one before it had made, and only the last stayed.
        const lack = lacks(need(file));
        if (lack.length) { const f = fetchAll(lack); if (!f.ok) return `it lacks ${lack.length} earlier commits (${f.err})`; }
        const f = git(['fetch', '-q', '--no-prune', '--no-tags', '--refmap=', file, `+refs/elanous/checkpoint/*:refs/op-keep/spot/${host.slice(-8)}/${at}-*`]);
        if (!f.ok) return `${f.err || 'the bundle could not be read'} (bundle ${files.indexOf(file) + 1} of ${files.length}, ${Math.ceil(statSync(file).size / 1024)} KB)`;
      }
      const got = new Set(git(['for-each-ref', '--format=%(objectname)', `refs/op-keep/spot/${host.slice(-8)}/`]).out.split('\n')), lost = shas.filter(s => !got.has(s));
      return lost.length ? `${lost.length} of ${shas.length} commits have no name at HQ` : null;
    },
  };
}

interface Held { host: string; since: string; tried: string; why: string; left: string[]; asked?: true; unreadTries?: Record<string, number> }
export interface KeepDeps {
  ssh: SshPort; now: Date; dir: string; doors?: KeepDoors; limit: { maxCheckpointMb: number; timeoutS: number; leftoverH?: number; testLeftoverH?: number; closedRuns?: () => readonly string[]; againMin: number; unreadTries?: number };
  usdPerHour?: number;
  /** the caller's ledger, and the card a person sees */
  event(row: Record<string, unknown>): void; ask?(key: string, text: string): void;
  /** a person read the list and lets the machine go with it */ agreed?(host: string): boolean;
}
/** The one question before any door deletes a machine. null = nothing on its disk is only there. A machine whose work could not be taken stays
 *  an hour and is tried again; after that a person gets the list. It holds that one machine and nothing else. */
export async function keepBeforeDelete(d: KeepDeps, host: string): Promise<string | null> {
  const file = join(d.dir, host + '.held.json');
  let was: Held | undefined;
  try { was = JSON.parse(readFileSync(file, 'utf8')) as Held; } catch { /* first time, or unreadable: asked now */ }
  const loose = () => takeLooseCommits({ ssh: d.ssh, dir: join(d.dir, host), doors: d.doors, event: row => d.event(row) }, host);   // last, and it holds nothing
  if (was?.asked && d.agreed?.(host)) { d.event({ kind: 'keep-agreed', host, left: was.left }); await loose(); return null; }
  if (was && +d.now - Date.parse(was.tried) < d.limit.againMin * 60_000) return was.why;
  const allowed = Object.entries(was?.unreadTries ?? {}).filter(([, n]) => n >= (d.limit.unreadTries ?? 3) - 1).map(([folder]) => folder);
  const r = await checkBeforeRetire(d.ssh, host, join(d.dir, host), d.limit, d.doors, allowed, row => d.event(row)).catch((e): RetireCheck => ({ hold: `checkpoint failed: ${String(e)}`, left: ['not read'] }));
  if (!('hold' in r)) {
    rmSync(file, { force: true });
    // Zero is said too: without it the ledger cannot tell «read, nothing was only there» from «not asked» (12-24: the first two machines that left).
    d.event(r.saved ? { kind: 'checkpoint', host, trees: r.saved, files: r.files } : { kind: 'keep-nothing', host });
    if (r.archives?.length) d.event({ kind: 'keep-unread-archived', host, archives: r.archives });
    await loose();
    return null;
  }
  if (!r.left) return r.hold;   // it is at work: the next round looks again
  const unreadTries = { ...was?.unreadTries };
  for (const folder of new Set(r.unread ?? [])) unreadTries[folder] = (unreadTries[folder] ?? 0) + 1;
  const next: Held = { unreadTries, host, since: was?.since ?? d.now.toISOString(), tried: d.now.toISOString(), why: r.hold, left: r.left.slice(0, 200), ...(was ? { asked: true as const } : {}) };
  mkdirSync(d.dir, { recursive: true }); writeFileSync(file + '.tmp', JSON.stringify(next)); renameSync(file + '.tmp', file);
  d.event({ kind: 'keep-held', host, why: r.hold, left: next.left });
  if (!was) d.ask?.('spot-keep:' + host, `${host} was to be deleted, but its work could not be taken to HQ: ${r.hold}. It stays and is tried again in ${d.limit.againMin} min.`);
  else if (!was.asked) d.ask?.('spot-keep-ask:' + host, `${host} still holds work HQ could not take, after ${d.limit.againMin} min: ${r.hold}. Only there: ${next.left.slice(0, 12).join(', ')}. `
    + `${d.usdPerHour === undefined ? '' : `It costs $${d.usdPerHour.toFixed(2)} an hour, held since ${next.since.slice(0, 16)}Z. `}`
    + `Take it by hand, or let it go with: eln world host set ${host} --cap delete_files_read=1`);
  return r.hold;
}
