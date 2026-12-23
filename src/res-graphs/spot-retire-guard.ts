/** SPOT-RETIRE-KEEPS-WORK: termination deletes the disk, and the ledgers do not know about work someone started over ssh.
 * Before a spot is terminated its guest is asked two things: is anything running, and is anything unsaved. */
import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SshPort } from '../kit/host-readiness/live.js';

/** A spot the guard rents and gives back by itself. A fixed machine that runs on a spot offer keeps its data like any fixed one, so ending it
 *  needs a yes. Older on-demand rows have no fixed flag. */
export const disposable = (w: { market: string; fixed?: boolean }): boolean => w.market === 'spot' && !w.fixed;

/**
 * Work = a process ≥ 60 s old that descends from sshd, or whose current directory is inside a git work tree.
 * A host's residence runs goals inside one long-lived process, so its own row (active goals, heartbeat ≤ 60 s) is read as well.
 * Unsaved = uncommitted files (ignored ones excluded) or commits no remote ref holds. They become refs through a temporary index, so
 * the work trees are not changed, then one bundle per repository. Any git error exits non-zero: unread is never «clean».
 * A `.git` link whose repository is already deleted has no history to save and is skipped.
 */
export const RETIRE_CHECK = String.raw`set -u
export GIT_OPTIONAL_LOCKS=0 GIT_AUTHOR_NAME=guardian GIT_AUTHOR_EMAIL=guardian@localhost GIT_COMMITTER_NAME=guardian GIT_COMMITTER_EMAIL=guardian@localhost
t=$(mktemp -d) || exit 1; trap 'rm -rf "$t"' EXIT
for r in ${'$'}{RETIRE_ROOTS:-$HOME /tmp /mnt}; do [ -d "$r" ] && find "$r" -maxdepth 6 -name .git -not -path '*/node_modules/*' -prune -print 2>/dev/null; done > "$t/git"
while IFS= read -r g; do (cd "$(dirname "$g")" 2>/dev/null && c=$(git rev-parse --git-common-dir 2>/dev/null) && cd "$c" 2>/dev/null && pwd -P); done < "$t/git" | sort -u > "$t/repos"
: > "$t/trees"
while IFS= read -r c; do git --git-dir="$c" worktree list --porcelain > "$t/list" || exit 1; sed -n 's/^worktree //p' "$t/list" | grep -vxF -e "$HOME" >> "$t/trees"; done < "$t/repos"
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
n=0; r=0
while IFS= read -r c; do
  r=$((r+1)); refs=
  git --git-dir="$c" worktree list --porcelain > "$t/list" || exit 1; sed -n 's/^worktree //p' "$t/list" > "$t/w"
  while IFS= read -r w; do
    [ "$(git -C "$w" rev-parse --is-inside-work-tree 2>/dev/null)" = true ] || continue   # a bare or deleted repository
    s=$(git -C "$w" status --porcelain) || exit 1
    h=$(git -C "$w" rev-parse HEAD) || exit 1
    if [ -n "$s" ]; then
      rm -f "$t/index"; cp "$(git -C "$w" rev-parse --path-format=absolute --git-path index)" "$t/index" || exit 1
      GIT_INDEX_FILE="$t/index" git -C "$w" add -A || exit 1
      tree=$(GIT_INDEX_FILE="$t/index" git -C "$w" write-tree) || exit 1
      h=$(git -C "$w" commit-tree "$tree" -p "$h" -m "checkpoint $w") || exit 1
    elif [ -z "$(git -C "$w" rev-list -1 "$h" --not --remotes)" ]; then continue; fi
    n=$((n+1)); ref="refs/elanous/checkpoint/$n-$(basename "$w" | tr -c 'A-Za-z0-9_\n-' _)"
    git --git-dir="$c" update-ref "$ref" "$h" || exit 1; refs="$refs $ref"
  done < "$t/w"
  [ -z "$refs" ] || git --git-dir="$c" bundle create -q "$t/$r.bundle" $refs --not --remotes || exit 1
  for ref in $refs; do git --git-dir="$c" update-ref -d "$ref"; done
done < "$t/repos"
echo "saved $n"
[ "$n" = 0 ] && exit 0
size=$(cat "$t"/*.bundle | wc -c); [ "$size" -le "${'$'}{RETIRE_MAX:-0}" ] || { echo "large $size"; exit 0; }
for b in "$t"/*.bundle; do echo "bundle $(sha256sum "$b" | cut -c1-64) $(base64 < "$b" | tr -d '\n')"; done
`;

export type RetireCheck = { hold: string } | { saved: number; files: string[] };

/** Ask the guest. Work, an unread answer or a checkpoint that did not arrive whole keeps the machine, with the reason. */
export async function checkBeforeRetire(ssh: SshPort, host: string, dir: string, limit: { maxCheckpointMb: number; timeoutS: number }): Promise<RetireCheck> {
  const r = await ssh(host, `RETIRE_MAX=${limit.maxCheckpointMb * 1024 * 1024}\n${RETIRE_CHECK}`, limit.timeoutS * 1000);
  if (r.status !== 0) return { hold: `unsaved work could not be read (exit ${r.status ?? 'timeout'})` };
  const lines = r.stdout.split('\n');
  const work = lines.filter(l => l.startsWith('work ')).map(l => l.slice(5));
  if (work.length) return { hold: `work running outside the ledgers: ${work.join(', ')}` };
  const saved = Number(/^saved (\d+)$/m.exec(r.stdout)?.[1] ?? NaN);
  if (!Number.isInteger(saved)) return { hold: 'unsaved work could not be read (no answer)' };
  const large = /^large (\d+)$/m.exec(r.stdout)?.[1];
  if (large) return { hold: `checkpoint of ${saved} work trees is too large (${large} bytes)` };
  const bundles = lines.filter(l => l.startsWith('bundle ')).map(l => l.split(' '));
  if (saved && !bundles.length) return { hold: `checkpoint of ${saved} work trees did not arrive` };
  const files: string[] = [];
  for (const [, sha, body] of bundles) {
    const bytes = Buffer.from(body ?? '', 'base64');
    if (createHash('sha256').update(bytes).digest('hex') !== sha) return { hold: `checkpoint of ${saved} work trees arrived damaged` };
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${sha!.slice(0, 16)}.bundle`);
    writeFileSync(`${file}.tmp`, bytes, { mode: 0o600 }); renameSync(`${file}.tmp`, file);
    files.push(file);
  }
  return { saved, files };
}
