/** SPOT-RETIRE-KEEPS-WORK: termination deletes the disk, and the ledgers do not know about work someone started over ssh.
 * Before a machine is terminated its guest is asked two things: is anything running, and is anything on no other disk.
 * SPOT-DELETE-ASKS-THE-DISK (12-24 02:32: three spots deleted with commits that existed nowhere else): the machine lifecycle was let past
 * these questions because «it already moved its work». It had not. Every door asks now, and work counts as moved only when HQ holds the
 * commits in its own repository. Three faces: observe = `checkpoint` and `keep-held` events, checkpoints/<host>.held.json · judge = the
 * guest's list against what HQ and GitHub hold · heal = taken again an hour later, and only then a person gets the list. */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
}

/**
 * Work = a process ≥ 60 s old that descends from sshd, or whose current directory is inside a git work tree.
 * A host's residence runs goals inside one long-lived process, so its own row (active goals, heartbeat ≤ 60 s) is read as well.
 * Unsaved = changed files (ignored ones and logins left out), and every commit a work tree, branch, stash or copy of another machine's
 * branch names that origin's branches do not hold. Asked first (RETIRE_MODE=ask, commits only), then taken without what HQ says it has:
 * they become refs through a temporary index, so the work trees are not changed, then one bundle per repository.
 * An origin on this same disk saves nothing. A git error names its unread folder; other repositories are still checked.
 * Left out: a \`.git\` link whose repository is deleted, a repository in a temporary folder whose origin is none, another temporary folder or a made-up address (a test made it), and a
 * pregate's own checkout of a pushed head, and folders under .eln-discard (scripts/land/discard.sh has given them up).
 */
export const RETIRE_CHECK = String.raw`set -u
export GIT_OPTIONAL_LOCKS=0 GIT_NO_LAZY_FETCH=1 GIT_AUTHOR_NAME=guardian GIT_AUTHOR_EMAIL=guardian@localhost GIT_COMMITTER_NAME=guardian GIT_COMMITTER_EMAIL=guardian@localhost
t=$(mktemp -d) || exit 1; trap 'rm -rf "$t"' EXIT
roots=${'$'}{RETIRE_ROOTS:-$HOME /tmp /var/tmp /mnt /data /srv}
bad() { echo "unread $1"; exit 1; }
lost() { echo "unread $1"; }
for r in $roots; do [ -d "$r" ] && find "$r" -maxdepth 6 \( \( -name node_modules -o -name .eln-discard \) -prune \) -o \( -name .git -prune -print \) -o \( -name HEAD -type f -print \) 2>/dev/null; done > "$t/git"
while IFS= read -r g; do d=$(dirname "$g"); case $g in */HEAD) [ -d "$d/objects" ] && [ -d "$d/refs" ] || continue;; esac
  (cd "$d" 2>/dev/null && c=$(git rev-parse --git-common-dir 2>/dev/null) && cd "$c" 2>/dev/null && printf '%s\t%s\n' "$(pwd -P)" "$d") || { [ -d "$g" ] && printf '%s\t%s\n' "$g" "$d"; }; done < "$t/git" | sort -u > "$t/from"
cut -f1 "$t/from" | sort -u > "$t/found"
tmps=${'$'}{RETIRE_TMP:-}; [ -n "$tmps${'$'}{RETIRE_ROOTS:-}" ] || tmps="/tmp /var/tmp"
while IFS= read -r c; do in=; for x in $tmps; do case $c in "$x"/*) in=1;; esac; done
  if [ -n "$in" ]; then u=$(git --git-dir="$c" config remote.origin.url); case ${'$'}{u#file://} in .*|/tmp/*|/var/tmp/*) continue;;
    # No address, or a test's made-up one, which nobody can fetch: left out when its history is as short as a test makes it. A copy of a real one is not.
    ''|https://github.com/example/*|git@github.com:example/*) [ ! -e "$c/shallow" ] && k=$(git --git-dir="$c" rev-list --all --count 2>/dev/null) && [ "$k" -le 20 ] && continue;; esac; fi
  echo "$c"; done < "$t/found" > "$t/repos"
: > "$t/trees"
while IFS= read -r c; do git --git-dir="$c" worktree list --porcelain > "$t/list" || continue; sed -n 's/^worktree //p' "$t/list" | grep -vxF -e "$HOME" >> "$t/trees"; done < "$t/repos"
ps -eo pid=,ppid=,etimes=,comm= > "$t/ps" 2>/dev/null || exit 1
awk '{p[$1]=$2;e[$1]=$3;c[$1]=$4} END{for(i in p){if(e[i]<60||c[i]~/^sshd/)continue;q=p[i];n=0;while(q>1&&n++<40){if(c[q]~/^sshd/){print "work " c[i];break}q=p[q]}}}' "$t/ps" > "$t/work"
awk '$3>=60{print $1,$4}' "$t/ps" | while read -r p n; do d=$(readlink "/proc/$p/cwd" 2>/dev/null) || continue
  while IFS= read -r w; do case "$d/" in "$w"/*) echo "work $n"; break;; esac; done < "$t/trees"; done >> "$t/work"
db="$HOME/.elanous/nexus/worker-registry.sqlite"
if [ -e "$db" ]; then DB="$db" PATH="$PATH:$HOME/.bun/bin" bun -e '
  const { Database } = require("bun:sqlite"); const db = new Database(process.env.DB, { readonly: true });
  let n = 0;
  if (db.query("select 1 from sqlite_master where name = ?").get("workers"))
    for (const r of db.query("select updated_at, capabilities_json from workers where id like ?").all("residence:%"))
      if (Date.now() - Date.parse(r.updated_at) <= 60000) n += Number(JSON.parse(r.capabilities_json || "{}").active) || 0;
  if (n > 0) console.log("work residence:" + n);' >> "$t/work" || exit 1; fi
if [ -s "$t/work" ]; then sort -u "$t/work" | head -5; exit 0; fi
if [ "${'$'}{RETIRE_MODE:-take}" = ask ]; then : ; else grep -E '^[0-9a-f]{40}$' | sort -u; fi > "$t/have"
n=0; r=0; : > "$t/results"
while IFS= read -r c; do
  r=$((r+1)); refs=
  (
  # What origin's branches hold is saved, unless origin is a folder of this same disk
  u=$(git --git-dir="$c" config remote.origin.url || echo /); u=${'$'}{u#file://}; from=--remotes=origin
  case $u in /*) for x in $roots; do case $u in /|"$x"/*) from=;; esac; done;; .*) from=;; esac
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
  cut -d' ' -f1 "$t/named" | sort -u > "$t/tips"
  if [ -s "$t/tips" ] && [ -s "$t/saved" ]; then cat "$t/tips" "$t/saved" > "$t/ask"; git --git-dir="$c" rev-list --stdin < "$t/ask" > "$t/new" || bad "$c"; sort -u "$t/new" | comm -12 - "$t/tips" > "$t/only"; else cp "$t/tips" "$t/only"; fi
  if [ "${'$'}{RETIRE_MODE:-take}" = ask ]; then sed 's/^/tip /' "$t/only"; exit 0; fi
  comm -23 "$t/only" "$t/have" > "$t/take"; comm -12 "$t/only" "$t/have" | sed 's/^/^/' | cat - "$t/saved" > "$t/not"
  while IFS= read -r h; do n=$((n+1)); ref="refs/elanous/checkpoint/$r.$n-$(awk -v h="$h" '$1==h{sub(/^[^ ]+ /,"");print;exit}' "$t/named" | sed 's#^refs/heads/##; s#.*/worktrees/##' | tr -c 'A-Za-z0-9_\n-' _ | cut -c1-80)"
    git --git-dir="$c" update-ref "$ref" "$h" || bad "$c"; refs="$refs $ref"; echo "kept $h"; done < "$t/take"
  while IFS= read -r w; do
    # One work tree that cannot be read is named; the others of the same repository are still taken
    if [ "$(git -C "$w" rev-parse --is-inside-work-tree 2>/dev/null)" != true ]; then
      [ ! -e "$w/.git" ] || { [ "$w/.git" = "$c" ] && [ "$(git --git-dir="$c" config --bool core.bare)" = true ]; } || lost "$w"
      continue   # a bare or deleted repository
    fi
    [ -e "$(dirname "$w")/fetch-head.raw" ] && continue
    s=$(git -C "$w" status --porcelain) || { lost "$w"; continue; }
    [ -n "$s" ] || continue
    h=$(git -C "$w" rev-parse HEAD) || { lost "$w"; continue; }
    rm -f "$t/index"; cp "$(git -C "$w" rev-parse --path-format=absolute --git-path index)" "$t/index" || { lost "$w"; continue; }
    GIT_INDEX_FILE="$t/index" git -C "$w" add -A -- . ':(exclude,glob)**/.env*' ':(exclude,glob)**/auth*.json' ':(exclude,glob)**/*credential*.json' ':(exclude,glob)**/*.pem' ':(exclude,glob)**/*.key' ':(exclude,glob)**/.worktrees/**' ':(exclude,glob)**/.elanous-test/worktrees/**' 2>/dev/null || { lost "$w"; continue; }
    tree=$(GIT_INDEX_FILE="$t/index" git -C "$w" write-tree) || { lost "$w"; continue; }
    [ "$tree" != "$(git -C "$w" rev-parse "$h^{tree}")" ] || continue
    h=$(git -C "$w" commit-tree "$tree" -p "$h" -m "checkpoint $w") || { lost "$w"; continue; }
    n=$((n+1)); ref="refs/elanous/checkpoint/$r.$n-$(basename "$w" | tr -c 'A-Za-z0-9_\n-' _)"
    git --git-dir="$c" update-ref "$ref" "$h" || { lost "$w"; continue; }; refs="$refs $ref"; echo "kept $h"
  done < "$t/w"
  ok=0; [ -z "$refs" ] || git --git-dir="$c" bundle create -q "$t/$r.bundle" --stdin $refs < "$t/not" || ok=1
  for ref in $refs; do git --git-dir="$c" update-ref -d "$ref"; done
  [ $ok = 0 ] || bad "$c"
  [ -z "$refs" ] || echo "from $(wc -c < "$t/$r.bundle") $c"
  ) > "$t/out.$r" || {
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
n=$(grep -c '^kept ' "$t/results" 2>/dev/null || :); echo "saved ${'$'}{n:-0}"
printf '%s' "${'$'}{RETIRE_ARCHIVE:-}" | base64 -d > "$t/archive-allowed" || exit 1
while IFS= read -r line; do
  case $line in 'unread '*) c=${'$'}{line#unread };; *) continue;; esac
  grep -Fx -- "$c" "$t/archive-allowed" >/dev/null || continue
  case $c in /*) ;; *) exit 1;; esac
  # Named from its own parent: under a .worktrees folder the exclusions would match the way there and leave an empty archive
  a="$t/archive.$(printf '%s' "$c" | sha256sum | cut -c1-64).tar"
  tar -cf "$a" --exclude='*/.env*' --exclude='*/auth*.json' --exclude='*/*credential*.json' --exclude='*/*.pem' --exclude='*/*.key' --exclude='*/.worktrees' --exclude='*/.elanous-test/worktrees' --exclude='*/node_modules' -C "$(dirname "$c")" -- "$(basename "$c")" && [ -n "$(tar -tf "$a" | head -1)" ] || { rm -f "$a"; continue; }
  printf '%s' "$c" | base64 | tr -d '\n' > "$a.path"
done < "$t/results"
find "$t" -maxdepth 1 \( -name '*.bundle' -o -name 'archive.*.tar' \) -type f > "$t/files"
size=0; while IFS= read -r f; do size=$((size + $(wc -c < "$f"))); done < "$t/files"
[ "$size" -le "${'$'}{RETIRE_MAX:-0}" ] || { echo "large $size"; exit 0; }
while IFS= read -r f; do
  sha=$(sha256sum "$f" | cut -c1-64); body=$(base64 < "$f" | tr -d '\n')
  case $f in *.bundle) echo "bundle $sha $body";; *) echo "archive $sha $(cat "$f.path") $body";; esac
done < "$t/files"
`;

/** How the answer begins when the machine is simply at work: nothing is unsaved then. */
export const OTHER_WORK = 'work running outside the ledgers: ';
/** left = what could not be taken, for a person: folder and size. Absent on a machine that is simply at work. */
export type RetireCheck = { hold: string; left?: string[]; unread?: string[] } | { saved: number; files: string[]; archives?: { folder: string; file: string }[] };

/** Ask the guest. Work, an unread answer or a checkpoint that did not arrive whole keeps the machine, with the reason. */
export async function checkBeforeRetire(ssh: SshPort, host: string, dir: string, limit: { maxCheckpointMb: number; timeoutS: number }, doors?: KeepDoors, archive: readonly string[] = []): Promise<RetireCheck> {
  const ask = async (vars: string, input = ''): Promise<{ lines: string[]; out: string } | { hold: string; left?: string[] }> => {
    const r = await ssh(host, `${vars}\n${RETIRE_CHECK}`, limit.timeoutS * 1000, input), lines = r.stdout.split('\n');
    const unread = lines.filter(l => l.startsWith('unread ')).map(l => l.slice(7));
    if (r.status !== 0) return { hold: `unsaved work could not be read (exit ${r.status ?? 'timeout'})`, left: unread.length ? unread : ['no answer from the machine'] };
    const work = lines.filter(l => l.startsWith('work ')).map(l => l.slice(5));
    return work.length ? { hold: `${OTHER_WORK}${work.join(', ')}` } : { lines, out: r.stdout };
  };
  let have: string[] = [];
  if (doors) {
    const first = await ask('RETIRE_MODE=ask');
    if ('hold' in first) return first;
    if (!/^asked$/m.test(first.out)) return { hold: 'unsaved work could not be read (no answer)', left: ['no answer from the machine'] };
    const tips = first.lines.filter(l => /^tip [0-9a-f]{40}$/.test(l)).map(l => l.slice(4));
    have = tips.length ? [...doors.held(tips)] : [];
  }
  const allowed = Buffer.from(archive.join('\n') + (archive.length ? '\n' : '')).toString('base64');
  const r = await ask(`RETIRE_MAX=${limit.maxCheckpointMb * 1024 * 1024} RETIRE_ARCHIVE=${allowed}`, have.join('\n') + '\n');
  if ('hold' in r) return r;
  const saved = Number(/^saved (\d+)$/m.exec(r.out)?.[1] ?? NaN);
  const unread = r.lines.filter(l => l.startsWith('unread ')).map(l => l.slice(7));
  if (!Number.isInteger(saved)) return { hold: 'unsaved work could not be read (no answer)', left: ['no answer from the machine'] };
  const left = r.lines.flatMap(l => { const m = /^from (\d+) (.+)$/.exec(l); return m ? [`${m[2]} (${Math.ceil(Number(m[1]) / 1024)} KB)`] : []; });
  const large = /^large (\d+)$/m.exec(r.out)?.[1];
  // The guest sends no checkpoint bodies at all when their combined size exceeds the limit.
  if (large) return { hold: `checkpoint of ${saved} work trees is too large (${large} bytes)`, left: [...unread, ...left], unread };
  const bundles = r.lines.filter(l => l.startsWith('bundle ')).map(l => l.split(' '));
  if (saved && !bundles.length) return { hold: `checkpoint of ${saved} work trees did not arrive`, left };
  const files: string[] = [];
  for (const [, sha, body] of bundles) {
    const bytes = Buffer.from(body ?? '', 'base64');
    if (createHash('sha256').update(bytes).digest('hex') !== sha) return { hold: `checkpoint of ${saved} work trees arrived damaged`, left };
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${sha!.slice(0, 16)}.bundle`);
    writeFileSync(`${file}.tmp`, bytes, { mode: 0o600 }); renameSync(`${file}.tmp`, file);
    files.push(file);
  }
  const shas = r.lines.filter(l => /^kept [0-9a-f]{40}$/.test(l)).map(l => l.slice(5));
  if (doors && saved) {
    if (shas.length !== saved) return { hold: `HQ was told of ${shas.length} commits, not ${saved}`, left };
    const why = doors.store(host, files, shas);
    if (why) return { hold: `HQ does not hold what it took: ${why}`, left };
  }
  const archives: { folder: string; file: string }[] = [];
  for (const line of r.lines.filter(l => l.startsWith('archive '))) {
    const parts = line.split(' '), [, sha, path, body] = parts;
    const folder = Buffer.from(path ?? '', 'base64').toString('utf8');
    const bytes = Buffer.from(body ?? '', 'base64');
    if (parts.length !== 4 || !unread.includes(folder) || !archive.includes(folder) || archives.some(a => a.folder === folder)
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
export function keepDoors(repo: () => string, now: () => Date = () => new Date()): KeepDoors {
  const git = (args: string[], input?: string) => {
    const r = spawnSync('git', ['--git-dir=' + repo(), ...args], { encoding: 'utf8', input, timeout: 120_000, maxBuffer: 1 << 28, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } });   // not-policy: one git call
    return { ok: r.status === 0, out: r.stdout ?? '', err: (r.stderr ?? '').trim().split('\n').at(-1) ?? '' };
  };
  const here = (shas: readonly string[]) => {
    const r = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], shas.join('\n') + '\n');
    return new Set(r.ok ? r.out.split('\n').flatMap(l => l.endsWith(' commit') ? [l.slice(0, 40)] : []) : []);
  };
  return {
    held(shas) {
      const out = here(shas);
      if (shas.every(s => out.has(s))) return out;
      const want = new Set(shas);
      for (const l of git(['ls-remote', 'origin']).out.split('\n')) if (want.has(l.slice(0, 40))) out.add(l.slice(0, 40));
      return out;
    },
    store(host, files, shas) {
      const at = now().toISOString().slice(0, 16).replace(/[^0-9]/g, '');
      for (const file of files) {
        // A bundle stands on commits GitHub has; HQ fetches the ones it lacks before it takes the rest.
        const need = readFileSync(file).toString('latin1').split('\n\n', 1)[0]!.split('\n').flatMap(l => /^-([0-9a-f]{40})/.exec(l)?.[1] ?? []);
        const lack = need.filter(s => !here(need).has(s));
        if (lack.length) { const f = git(['fetch', '-q', '--no-tags', '--refmap=', 'origin', ...lack]); if (!f.ok) return `it lacks ${lack.length} earlier commits (${f.err})`; }
        const f = git(['fetch', '-q', '--no-tags', '--refmap=', file, `+refs/elanous/checkpoint/*:refs/op-keep/spot/${host.slice(-8)}/${at}-*`]);
        if (!f.ok) return f.err || 'the bundle could not be read';
      }
      const got = here(shas), lost = shas.filter(s => !got.has(s));
      return lost.length ? `${lost.length} of ${shas.length} commits are missing` : null;
    },
  };
}

interface Held { host: string; since: string; tried: string; why: string; left: string[]; asked?: true; unreadTries?: Record<string, number> }
export interface KeepDeps {
  ssh: SshPort; now: Date; dir: string; doors?: KeepDoors; limit: { maxCheckpointMb: number; timeoutS: number; againMin: number; unreadTries?: number };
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
  if (was?.asked && d.agreed?.(host)) { d.event({ kind: 'keep-agreed', host, left: was.left }); return null; }
  if (was && +d.now - Date.parse(was.tried) < d.limit.againMin * 60_000) return was.why;
  const allowed = Object.entries(was?.unreadTries ?? {}).filter(([, n]) => n >= (d.limit.unreadTries ?? 3) - 1).map(([folder]) => folder);
  const r = await checkBeforeRetire(d.ssh, host, join(d.dir, host), d.limit, d.doors, allowed).catch((e): RetireCheck => ({ hold: `checkpoint failed: ${String(e)}`, left: ['not read'] }));
  if (!('hold' in r)) {
    rmSync(file, { force: true });
    // Zero is said too: without it the ledger cannot tell «read, nothing was only there» from «not asked» (12-24: the first two machines that left).
    d.event(r.saved ? { kind: 'checkpoint', host, trees: r.saved, files: r.files } : { kind: 'keep-nothing', host });
    if (r.archives?.length) d.event({ kind: 'keep-unread-archived', host, archives: r.archives });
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
