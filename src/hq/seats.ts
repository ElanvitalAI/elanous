// HQ seat folders are disposable views of one bare repository. No scheduler or human checkout is modified here.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { runGitCommand } from '../git-fs/runner.js';
import { remoteUrlShell, remoteUrlVia } from '../git-fs/origin-url.js';
import { runGhCliWithResult, type GhCliResult } from '../git-fs/gh-cli.js';
import { registeredSeats } from '../seat-address/seat-address.js';
import { debug } from '../debug/log.js';
import { ensureHqPrePushHook, hqPrePushHookScript } from './push-check.js';

type HqSeatRole = 'OP' | 'MK' | 'TC' | 'UX';
const ROLES: readonly string[] = ['OP', 'MK', 'TC', 'UX'];
interface HouseLedger {
  home: { kind: 'home'; path: string; source: 'cli-resolved' };
  remoteSeats?: Partial<Record<HqSeatRole, { host: string; path: string }>>;
  // `reclaiming` records the original work branch tip; checkoutTip is needed if done detached a different branch.
  sandboxes: Record<string, { kind: 'sandbox'; path: string; owner: HqSeatRole; reclaiming?: string; checkoutTip?: string; checkoutBranch?: string }>;
}

function hqRoot(home = process.env.HOME): string {
  if (!home) throw new Error('HOME is required (or pass --root)');
  return join(home, 'elanous-hq');
}

/** OP-ELAN-VIEW-FU: a seat's detached worktree folder (`<hq>/seats/<ROLE>` · the `eln hq seat` layout) · ELANOUS_HQ_ROOT overrides the root. */
export function hqSeatPath(role: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(env.ELANOUS_HQ_ROOT || hqRoot(env.HOME), 'seats', role);
}

// A first fetch or checkout of the real monorepo takes minutes; only fetch gets the long ceiling.
function git(cwd: string, ...args: string[]): string {
  const result = runGitCommand(cwd, args, { encoding: 'utf8', timeout: args.includes('fetch') ? 1_800_000 : 600_000 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr.trim() || `exit ${result.status}`}`);
  return result.stdout.trim();
}

function repository(root: string): string {
  const repo = join(root, 'repo.git');
  if (git(repo, 'rev-parse', '--is-bare-repository') !== 'true') throw new Error(`not a bare repository: ${repo}`);
  return repo;
}

const MAIN_FETCH_REFSPEC = '+refs/heads/main:refs/remotes/origin/main';

/** Keep the shared mirror's remote-tracking namespace bounded to main, including mirrors created by older versions. */
function configureMainOnlyFetch(repo: string): void {
  git(repo, 'config', '--replace-all', 'remote.origin.fetch', MAIN_FETCH_REFSPEC);
  const refs = git(repo, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin').split('\n').filter(Boolean);
  for (const ref of refs) if (ref !== 'refs/remotes/origin/main') git(repo, 'update-ref', '--no-deref', '-d', ref);
}

function ledgerPath(root: string): string { return join(root, 'house.json'); }

/** Read-only launch lookup: the registered home and detached seat must exist; never create or refresh a view. */
export function resolveHqLaunchSeat(role: string, home: string, options: { root?: string } = {}): string {
  if (!registeredSeats().some(seat => seat.id === role)) throw new Error(`unregistered seat: ${role}`);
  const root = resolve(options.root ?? hqRoot());
  const registeredHome = readLedger(root).home.path;
  if (realpathSync(home) !== realpathSync(registeredHome)) throw new Error(`house.json home mismatch: registered ${registeredHome}; requested ${home}`);
  const path = join(root, 'seats', role);
  assertRegisteredWorktree(repository(root), path);
  const head = runGitCommand(path, ['symbolic-ref', '--quiet', 'HEAD'], { encoding: 'utf8' });
  if (head.status === 0) throw new Error(`not a detached seat: ${path}`);
  if (head.status !== 1) throw new Error(`git symbolic-ref --quiet HEAD: ${head.stderr.trim() || `exit ${head.status}`}`);
  return path;
}

/** Installed-CLI argv: absolute runtime + absolute CLI entry, so a launch never resolves `bin/elanous.mjs` against its cwd. */
export function installedCliArgv(args: readonly string[] = []): string[] {
  return [process.execPath, resolve(import.meta.dir, '../../bin/elanous.mjs'), ...args];
}

function readLedger(root: string): HouseLedger {
  const ledger = JSON.parse(readFileSync(ledgerPath(root), 'utf8')) as HouseLedger;
  if (!ledger.home?.path || !ledger.sandboxes || typeof ledger.sandboxes !== 'object') throw new Error('invalid house.json; refusing to guess houses');
  return ledger;
}
function saveLedger(root: string, ledger: HouseLedger): void {
  const path = ledgerPath(root);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
  try { renameSync(tmp, path); }
  catch (error) { rmSync(tmp, { force: true }); throw error; }
}
// The lock covers the read as well as the atomic rename: a rename alone cannot prevent lost updates.
// It also serializes repo.git worktree/branch mutations: the git runner retries lock contention, and a
// retried `worktree add -b` that already created its branch fails with "branch already exists".
function withLedgerLock<T>(root: string, update: () => T, waitMs = 120_000): T {
  const lock = `${ledgerPath(root)}.lock`;
  const deadline = Date.now() + waitMs;
  while (true) {
    try { mkdirSync(lock); break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error(`house.json lock timed out: ${lock}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
  try { return update(); }
  finally { rmdirSync(lock); }
}
/** Caller must hold the ledger lock. */
function updateLedgerLocked(root: string, update: (ledger: HouseLedger) => void): void {
  const ledger = readLedger(root);
  update(ledger);
  saveLedger(root, ledger);
}
function roleOf(value: string): HqSeatRole {
  if (!ROLES.includes(value)) throw new Error(`invalid seat role: ${value} (OP|MK|TC|UX)`);
  return value as HqSeatRole;
}
function workName(name: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) throw new Error(`invalid work name: ${name}`);
  return name;
}
function clean(path: string): boolean { return git(path, 'status', '--porcelain') === ''; }
function assertRegisteredWorktree(repo: string, path: string): void {
  // The path itself must be the registered worktree: a symlink to another registered worktree
  // (e.g. seats/TC -> work/TC-fix1) would otherwise pass and let a refresh detach that work.
  if (lstatSync(path).isSymbolicLink()) throw new Error(`not a worktree of ${repo}: ${path} (symlink)`);
  const own = join(realpathSync(dirname(path)), basename(path));
  const entries = git(repo, 'worktree', 'list', '--porcelain').split('\n');
  const registered = entries.some(line => line.startsWith('worktree ') && line.slice(9) === own);
  if (!registered) throw new Error(`not a worktree of ${repo}: ${path}`);
  if (realpathSync(git(path, 'rev-parse', '--git-common-dir')) !== realpathSync(repo)) {
    throw new Error(`not a worktree of ${repo}: ${path}`);
  }
}
const SANDBOX_IGNORE = '/.elanous-test/';
// The sandbox is filled by ordinary work, so every view of repo.git ignores it: `status` stays clean and
// `worktree remove` (no --force) deletes it with the worktree instead of refusing a merged work.
function ensureSandboxIgnored(repo: string): void {
  const exclude = join(repo, 'info', 'exclude');
  const current = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (current.split('\n').includes(SANDBOX_IGNORE)) return;
  mkdirSync(join(repo, 'info'), { recursive: true });
  writeFileSync(exclude, `${current}${current && !current.endsWith('\n') ? '\n' : ''}${SANDBOX_IGNORE}\n`);
}
// A local relative origin (`../remote.git`) is relative to the calling checkout, not to repo.git. Git itself
// resolves it from the checkout's top level even when run from a subdirectory, so the same base is used here.
function originUrlOf(cwd: string): string {
  const url = remoteUrlVia((argv) => { const r = runGitCommand(cwd, argv, { encoding: 'utf8' }); return r.status === 0 ? r.stdout : null; });
  if (url === null) throw new Error('git config --get remote.origin.url: no origin');
  return url;
}
function callerOrigin(): string {
  // GH-MIRROR-ORIGIN-URL-SAFE: the raw configured URL — a fetch mirror's insteadOf would hand repo.git a local mirror path
  const origin = originUrlOf(process.cwd());
  const url = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(origin);
  const scpLike = /^[^/]*:/.test(origin);
  if (url || scpLike || isAbsolute(origin)) return origin;
  return resolve(git(process.cwd(), 'rev-parse', '--show-toplevel'), origin);
}
function mergedIntoMain(repo: string, commit: string): boolean {
  const merged = runGitCommand(repo, ['merge-base', '--is-ancestor', commit, 'refs/remotes/origin/main'], { encoding: 'utf8' });
  if (merged.status !== 0 && merged.status !== 1) throw new Error(`cannot verify merge: ${merged.stderr.trim()}`);
  return merged.status === 0;
}

export type MergedPrProof = { status: 'pr-merged'; number: number } | { status: 'not-merged' | 'unknown' };
const MERGED_PR_QUERY_LIMIT = 1000;

/** Read-only PR evidence from the HQ mirror's origin, never the caller's current repository. */
export function proveMergedPr(repo: string, branch: string, tip: string, gh: (args: string[]) => GhCliResult = runGhCliWithResult, base?: string): MergedPrProof {
  if (!repo || !branch || !tip) return { status: 'unknown' };
  let result: GhCliResult;
  try {
    // Read the unexpanded URL: `git remote get-url` applies url.*.insteadOf, possibly turning a
    // hosted origin into a local mirror and losing the repository identity gh must query.
    const origin = git(repo, 'config', '--local', '--get', 'remote.origin.url');
    const url = /^(?:https?:\/\/|ssh:\/\/)(?:[^@/]+@)?([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(origin);
    const scp = /^(?:[^@]+@)?([^:/]+):([^/]+)\/([^/]+?)(?:\.git)?$/.exec(origin);
    if (!url && !scp) return { status: 'unknown' };
    const target = url ? `${url[1]}/${url[2]}/${url[3]}` : `${scp![1]}/${scp![2]}/${scp![3]}`;
    result = gh(['pr', 'list', '--state', 'merged', '--head', branch, ...(base ? ['--base', base] : []), '--json', 'number,headRefOid', '--limit', String(MERGED_PR_QUERY_LIMIT), '--repo', target]);
  } catch { return { status: 'unknown' }; }
  if (!result.ok || result.maybeTruncated) return { status: 'unknown' };
  let parsed: unknown;
  try { parsed = JSON.parse(result.stdout.toString('utf8')); }
  catch { return { status: 'unknown' }; }
  if (!Array.isArray(parsed) || !parsed.every((pr): pr is { number: number; headRefOid: string } =>
    pr !== null && typeof pr === 'object' && Number.isSafeInteger(pr.number) && pr.number > 0
    && typeof pr.headRefOid === 'string' && pr.headRefOid.length > 0)) return { status: 'unknown' };
  const matching = parsed.find(pr => pr.headRefOid === tip);
  return matching ? { status: 'pr-merged', number: matching.number }
    : { status: parsed.length >= MERGED_PR_QUERY_LIMIT ? 'unknown' : 'not-merged' };
}

// Attached tips use their branch; a detached HEAD is checked separately from the registered work tip.
function landedTip(repo: string, branch: string, tip: string, gh: (args: string[]) => GhCliResult): 'ancestor' | 'pr-merged' | 'tree-equal' | null {
  if (mergedIntoMain(repo, tip)) return 'ancestor';
  if (proveMergedPr(repo, branch, tip, gh, 'main').status === 'pr-merged') return 'pr-merged';
  return treeEqualToMain(repo, tip) ? 'tree-equal' : null;
}

function judgeLandedTip(repo: string, branch: string, tip: string, gh: (args: string[]) => GhCliResult): boolean {
  const rule = landedTip(repo, branch, tip, gh);
  try { debug.log('hq.work', 'done-judged', { branch, tip, rule: rule ?? 'not-merged' }); } catch { /* observation must not change the verdict */ }
  return rule !== null;
}

// Squash changes commit identity. Check the changed paths together against a fetched main
// snapshot, not merely the latest tree: a later main commit may have edited those paths again.
function treeEqualToMain(repo: string, tip: string): boolean {
  const main = 'refs/remotes/origin/main';
  const base = git(repo, 'merge-base', tip, main);
  const changed = runGitCommand(repo, ['diff', '--name-only', '-z', base, tip], { encoding: 'utf8' });
  if (changed.status !== 0) throw new Error(`cannot verify changed files: ${changed.stderr.trim() || `exit ${changed.status}`}`);
  const files = changed.stdout.split('\0').filter(Boolean);
  if (files.length === 0) return false;
  const equalAt = (commit: string): boolean => {
    const equal = runGitCommand(repo, ['diff', '--quiet', tip, commit, '--', ...files], { encoding: 'utf8' });
    if (equal.status !== 0 && equal.status !== 1) throw new Error(`cannot verify tree equality: ${equal.stderr.trim() || `exit ${equal.status}`}`);
    return equal.status === 0;
  };
  if (equalAt(main)) return true;
  // Only first-parent main snapshots can establish a previous landing; a side branch alone cannot.
  const history = git(repo, 'log', '--first-parent', '--format=%H', `${base}..${main}`, '--', ...files);
  return history.split('\n').filter(Boolean).some(equalAt);
}
// Git lock files are created exclusively; ours carry our pid. A lock left by a killed `work done` is never
// removed automatically (between our check and a delete, a live git could have re-taken it): the error names it.
function takeLock(lock: string): void {
  try { writeFileSync(lock, `hq-done ${process.pid}\n`, { flag: 'wx' }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    let content = '';
    try { content = readFileSync(lock, 'utf8').trim(); } catch { /* gone or unreadable: report as held */ }
    const owner = /^hq-done (\d+)$/.exec(content);
    if (owner && !processAlive(Number(owner[1]))) throw new Error(`stale lock from a stopped hq work done (pid ${owner[1]}): remove ${lock} and rerun`);
    throw error;
  }
}
function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}
// Scoped `worktree prune`: drop only the admin entry whose checkout is `path` and is already gone.
function removeStaleWorktreeAdmin(repo: string, path: string): void {
  const admins = join(repo, 'worktrees');
  if (!existsSync(admins) || existsSync(path)) return;
  for (const name of readdirSync(admins)) {
    const gitdir = join(admins, name, 'gitdir');
    if (existsSync(gitdir) && readFileSync(gitdir, 'utf8').trim() === join(path, '.git')) rmSync(join(admins, name), { recursive: true, force: true });
  }
}
function quoteShell(value: string): string { return `'${value.replaceAll("'", "'\\''")}'`; }

type RemoteSeatOutcome = 'created' | 'unchanged' | 'refreshed' | 'dirty' | 'removed';
type RemoteSeatRunner = (host: string, script: string) => { status: number | null; stdout: string; stderr: string; error?: string };

function remoteSeatRunner(host: string, script: string): { status: number | null; stdout: string; stderr: string; error?: string } {
  const command = `bash -c ${quoteShell(script)}`;
  const result = spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, command], {
    encoding: 'utf8', timeout: 1_800_000,
  });
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', ...(result.error ? { error: result.error.message } : {}) };
}

function remoteSeatScript(role: HqSeatRole, action: 'create' | 'refresh' | 'delete', origin: string): string {
  const common = String.raw`set -euo pipefail
root="$HOME/elanous-hq"
repo="$root/repo.git"
path="$root/seats/${role}"
`;
  const registered = String.raw`if [ -L "$path" ]; then echo "seat path is a symlink: $path" >&2; exit 1; fi
worktrees="$(git --git-dir="$repo" worktree list --porcelain)"
if ! printf '%s\n' "$worktrees" | grep -Fqx "worktree $path"; then
  echo "not a registered HQ seat worktree: $path" >&2; exit 1
fi
`;
  const clone = action === 'delete'
    ? 'echo "remote seat repository is missing: $repo" >&2; exit 1'
    : `git clone --bare --filter=blob:none --single-branch --branch main ${quoteShell(origin)} "$repo"`;
  const repositoryCheck = String.raw`if [ -L "$root" ]; then echo "HQ root is a symlink: $root" >&2; exit 1; fi
if [ ! -d "$root" ]; then echo "HQ root is missing: $root" >&2; exit 1; fi
if [ -L "$repo" ]; then echo "HQ bare repository is a symlink: $repo" >&2; exit 1; fi
if [ ! -e "$repo" ]; then echo "remote seat repository is missing: $repo" >&2; exit 1; fi
if [ "$(git --git-dir="$repo" rev-parse --is-bare-repository)" != true ]; then
  echo "not a bare repository: $repo" >&2; exit 1
fi
remote_origin="$(${remoteUrlShell('"$repo"')})"
if [ "$remote_origin" != ${quoteShell(origin)} ]; then
  echo "remote origin mismatch; refusing to reuse repository" >&2; exit 1
fi
`;
  const setup = String.raw`if [ -L "$root" ]; then echo "HQ root is a symlink: $root" >&2; exit 1; fi
mkdir -p "$root"
if [ -L "$repo" ]; then echo "HQ bare repository is a symlink: $repo" >&2; exit 1; fi
gh auth setup-git
if [ ! -e "$repo" ]; then
  ${clone}
fi
if [ "$(git --git-dir="$repo" rev-parse --is-bare-repository)" != true ]; then
  echo "not a bare repository: $repo" >&2; exit 1
fi
remote_origin="$(${remoteUrlShell('"$repo"')})"
if [ "$remote_origin" != ${quoteShell(origin)} ]; then
  echo "remote origin mismatch; refusing to reuse repository" >&2; exit 1
fi
hook="$repo/hooks/pre-push"
mkdir -p "$repo/hooks"
if [ -L "$hook" ]; then echo "cannot install HQ pre-push check: hook is a symlink" >&2; exit 1; fi
if [ -e "$hook" ] && ! grep -Fq '# elanous-hq-pre-push-' "$hook"; then
  echo "cannot install HQ pre-push check: unmanaged hook at $hook" >&2; exit 1
fi
hook_tmp="$(mktemp "$repo/hooks/.pre-push.XXXXXXXX")"
trap 'rm -f "$hook_tmp"' EXIT
printf '%s' ${quoteShell(hqPrePushHookScript())} > "$hook_tmp"
chmod 755 "$hook_tmp"
mv -f "$hook_tmp" "$hook"
trap - EXIT
git --git-dir="$repo" config --replace-all remote.origin.fetch ${quoteShell(MAIN_FETCH_REFSPEC)}
refs="$(git --git-dir="$repo" for-each-ref --format='%(refname)' refs/remotes/origin)"
while IFS= read -r ref; do
  [ -z "$ref" ] || [ "$ref" = refs/remotes/origin/main ] || git --git-dir="$repo" update-ref --no-deref -d "$ref"
done <<< "$refs"
git --git-dir="$repo" fetch --prune -q origin
mkdir -p "$root/seats" "$root/work"
touch "$root/.metadata_never_index" "$root/seats/.metadata_never_index" "$root/work/.metadata_never_index"
`;
  if (action === 'delete') {
    return `${common}if [ ! -e "$path" ] && [ ! -L "$path" ]; then echo HQ_SEAT_RESULT=removed; exit 0; fi
${repositoryCheck}${registered}if [ -n "$(git -C "$path" status --porcelain --ignored=matching)" ]; then
  echo "seat has tracked, untracked, or ignored data; refusing to remove: $path" >&2; exit 1
fi
if git -C "$path" symbolic-ref --quiet HEAD >/dev/null; then
  echo "seat HEAD is attached to a branch; refusing to remove: $path" >&2; exit 1
else
  rc=$?
  if [ "$rc" -ne 1 ]; then echo "cannot verify detached seat HEAD: $path" >&2; exit "$rc"; fi
fi
head="$(git -C "$path" rev-parse HEAD)"
if git --git-dir="$repo" merge-base --is-ancestor "$head" refs/remotes/origin/main; then
  :
else
  rc=$?
  if [ "$rc" -eq 1 ]; then echo "seat has an unmerged commit; refusing to remove: $head" >&2; else echo "cannot verify remote seat HEAD: $head" >&2; fi
  exit "$rc"
fi
git --git-dir="$repo" worktree remove "$path"
echo HQ_SEAT_RESULT=removed
`;
  }
  const actionBody = action === 'create'
    ? String.raw`if [ -e "$path" ]; then
${registered}  if git -C "$path" symbolic-ref --quiet HEAD >/dev/null; then
    echo "seat HEAD is attached to a branch; refusing to reuse: $path" >&2; exit 1
  else
    rc=$?
    if [ "$rc" -ne 1 ]; then echo "cannot verify detached seat HEAD: $path" >&2; exit "$rc"; fi
  fi
  echo HQ_SEAT_RESULT=unchanged
else
  git --git-dir="$repo" worktree add --detach "$path" refs/remotes/origin/main
  echo HQ_SEAT_RESULT=created
fi`
    : String.raw`if [ ! -e "$path" ]; then echo "remote seat does not exist: $path" >&2; exit 1; fi
${registered}if [ -n "$(git -C "$path" status --porcelain)" ]; then echo HQ_SEAT_RESULT=dirty; exit 0; fi
if git -C "$path" symbolic-ref --quiet HEAD >/dev/null; then
  echo "seat HEAD is attached to a branch; refusing to refresh: $path" >&2; exit 1
else
  rc=$?
  if [ "$rc" -ne 1 ]; then echo "cannot verify detached seat HEAD: $path" >&2; exit "$rc"; fi
fi
head="$(git -C "$path" rev-parse HEAD)"
if git --git-dir="$repo" merge-base --is-ancestor "$head" refs/remotes/origin/main; then
  git -C "$path" checkout --detach refs/remotes/origin/main
  echo HQ_SEAT_RESULT=refreshed
else
  rc=$?
  if [ "$rc" -eq 1 ]; then echo HQ_SEAT_RESULT=dirty; else echo "cannot verify remote seat HEAD: $head" >&2; exit "$rc"; fi
fi`;
  return `${common}${setup}${actionBody}\n`;
}

function ensureRemoteSeatLedger(root: string, home?: string): HouseLedger {
  if (existsSync(ledgerPath(root))) return readLedger(root);
  if (!home) throw new Error('remote HQ seat requires a resolved home for house.json');
  mkdirSync(home, { recursive: true });
  const resolvedHome = realpathSync(home);
  mkdirSync(root, { recursive: true });
  return withLedgerLock(root, () => {
    if (!existsSync(ledgerPath(root))) saveLedger(root, { home: { kind: 'home', path: resolvedHome, source: 'cli-resolved' }, sandboxes: {}, remoteSeats: {} });
    return readLedger(root);
  });
}

function hqRemoteSeat(role: HqSeatRole, root: string, options: { host?: string; refresh?: boolean; delete?: boolean; home?: string; ssh?: RemoteSeatRunner }): { path: string; outcome: RemoteSeatOutcome } {
  if (options.delete && options.refresh) throw new Error('--delete and --refresh cannot be combined');
  ensureRemoteSeatLedger(root, options.home);
  return withLedgerLock(root, () => {
    const ledger = readLedger(root);
    const registered = ledger.remoteSeats?.[role];
    const host = options.host ?? registered?.host;
    if (!host || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(host)) throw new Error('remote HQ seat requires a valid --host SSH alias');
    if (registered && registered.host !== host) throw new Error(`remote seat ${role} is registered on ${registered.host}; remove it there before moving to ${host}`);
    const action = options.delete ? 'delete' : options.refresh ? 'refresh' : 'create';
    if (action !== 'create' && !registered) throw new Error(`remote seat ${role} is not registered in house.json`);
    const origin = callerOrigin();
    const worktree = `${host}:~/elanous-hq/seats/${role}`;
    const startedAt = Date.now();
    let ok = false;
    try {
      const result = (options.ssh ?? remoteSeatRunner)(host, remoteSeatScript(role, action, origin));
      if (result.status !== 0) {
        const details = [
          result.stderr.length > 0 ? `stderr:\n${result.stderr}` : '',
          result.stdout.length > 0 ? `stdout:\n${result.stdout}` : '',
          result.error ? `spawn error:\n${result.error}` : '',
        ].filter(Boolean).join('\n');
        const reason = details || 'remote command returned no output';
        try { debug.log('hq.seat', 'remote-operation-failed', { role, host, action, status: result.status, reason }); } catch { /* observation must not change the verdict */ }
        throw new Error(`remote hq seat ${role} on ${host} (exit ${result.status})\n${reason}`);
      }
      const marker = /^HQ_SEAT_RESULT=(created|unchanged|refreshed|dirty|removed)$/m.exec(result.stdout)?.[1] as RemoteSeatOutcome | undefined;
      if (!marker) throw new Error(`remote hq seat ${role} on ${host}: missing operation result marker\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
      updateLedgerLocked(root, current => {
        current.remoteSeats ??= {};
        if (marker === 'removed') delete current.remoteSeats[role];
        else current.remoteSeats[role] = { host, path: `~/elanous-hq/seats/${role}` };
      });
      try { debug.log('hq.seat', 'remote-operation', { role, host, action, outcome: marker }); } catch { /* observation must not change the verdict */ }
      ok = true;
      return { path: worktree, outcome: marker };
    } finally {
      try { debug.log('hq.seat.remote', 'remote-operation', { op: action, host, worktree, ok, ms: Math.max(0, Date.now() - startedAt) }); } catch { /* observation must not change the verdict */ }
    }
  }, 1_830_000);
}

/** Origin is read from the calling checkout; nothing in that checkout is moved or reconfigured. */
export function hqInit(options: { root?: string; home?: string } = {}): { root: string; created: boolean; cron: string } {
  const root = resolve(options.root ?? hqRoot());
  const repo = join(root, 'repo.git');
  if (!options.home) throw new Error('resolved home house is required to register house.json');
  mkdirSync(options.home, { recursive: true });
  const home = realpathSync(options.home);
  mkdirSync(root, { recursive: true });
  // Concurrent inits serialize here: the repo.git setup and the first house.json registration are both
  // decided under the ledger lock, so neither side can overwrite the other or miss a home mismatch.
  const created = withLedgerLock(root, () => {
    if (existsSync(ledgerPath(root))) {
      const registered = readLedger(root).home.path;
      if (registered !== home) throw new Error(`house.json home mismatch: registered ${registered}; requested ${home}`);
    }
    const fresh = !existsSync(repo);
    if (fresh) {
      const source = callerOrigin();
      git(root, 'init', '--bare', repo);
      git(repo, 'remote', 'add', 'origin', source);
    }
    repository(root);
    ensureHqPrePushHook(repo);
    if (!fresh) {
      // An existing mirror must be of the repository init is run for; never re-point or reuse another one.
      const mirrored = remoteUrlVia((argv) => { const r = runGitCommand(repo, argv, { encoding: 'utf8' }); return r.status === 0 ? r.stdout : null; });
      const caller = callerOrigin();
      if (mirrored !== null && mirrored !== caller) throw new Error(`repo.git mirrors ${mirrored}, not ${caller}; refusing to reuse ${root}`);
    }
    // An interrupted first fetch leaves a bare repository but no origin/main. Finish it on retry.
    const remote = remoteUrlVia((argv) => { const r = runGitCommand(repo, argv, { encoding: 'utf8' }); return r.status === 0 ? r.stdout : null; });
    if (remote === null) {
      // Only an empty, just-initialized repo.git (an init stopped before `remote add`) is finished here.
      if (git(repo, 'for-each-ref') !== '' || existsSync(join(repo, 'worktrees'))) throw new Error(`repo.git has no origin but is not empty; refusing to adopt ${repo}`);
      const source = callerOrigin();
      git(repo, 'remote', 'add', 'origin', source);
    }
    const main = runGitCommand(repo, ['rev-parse', '--verify', 'refs/remotes/origin/main'], { encoding: 'utf8' });
    configureMainOnlyFetch(repo);
    if (fresh || remote === null || main.status !== 0) {
      git(repo, 'fetch', 'origin');
    }
    git(repo, 'rev-parse', '--verify', 'refs/remotes/origin/main');
    if (!existsSync(ledgerPath(root))) {
      saveLedger(root, { home: { kind: 'home', path: home, source: 'cli-resolved' }, sandboxes: {} });
    }
    return fresh;
  }, 2_100_000); // longer than the 30-minute first fetch, so a concurrent init reaches the home check
  // Print only: OP installs the line. Only existing role views can be refreshed; init never creates seats.
  // cron runs with a minimal PATH, so the line names this runtime and CLI entry by absolute path.
  const cli = [process.execPath, process.argv[1]].filter((part): part is string => Boolean(part)).map(part => quoteShell(resolve(part))).join(' ');
  const script = `${ROLES.map(role => `( [ ! -d ${quoteShell(join(root, 'seats', role))} ] || ${cli} hq seat ${role} --refresh --root ${quoteShell(root)} )`).join(' && ')}`;
  const cron = `*/5 * * * * ${script}`;
  return { root, created, cron };
}

// A skipped refresh leaves the seat looking idle to every other surface: one observation line carries the
// reason and how far the kept HEAD trails the fetched origin/main. Observation never changes the verdict
// (same rule as judgeLandedTip).
function observeRefreshSkipped(path: string, role: HqSeatRole, reason: 'dirty' | 'unlanded-head', head?: string): void {
  try {
    const tip = head ?? git(path, 'rev-parse', 'HEAD');
    const behind = runGitCommand(path, ['rev-list', '--count', 'HEAD..refs/remotes/origin/main'], { encoding: 'utf8' });
    const count = behind.status === 0 && /^\d+$/.test(behind.stdout.trim()) ? Number(behind.stdout.trim()) : null;
    debug.log('hq.seat', 'refresh-skipped', { role, path, reason, head: tip, behind: count });
  } catch { /* observation must not change the verdict */ }
}

export function hqSeat(value: string, options: { root?: string; refresh?: boolean; host?: string; delete?: boolean; home?: string; ssh?: RemoteSeatRunner } = {}): { path: string; outcome: RemoteSeatOutcome } {
  const role = roleOf(value);
  const root = resolve(options.root ?? hqRoot());
  const remoteRegistration = existsSync(ledgerPath(root)) ? readLedger(root).remoteSeats?.[role] : undefined;
  if (options.host || options.delete || remoteRegistration) return hqRemoteSeat(role, root, options);
  const repo = repository(root);
  ensureHqPrePushHook(repo);
  readLedger(root);
  const path = join(root, 'seats', role);
  // A new seat starts from the current origin/main, not from whatever the mirror last fetched.
  if (!existsSync(path)) git(repo, 'fetch', 'origin');
  const created = withLedgerLock(root, () => {
    if (existsSync(path)) return false;
    mkdirSync(join(root, 'seats'), { recursive: true });
    // A seat folder deleted by hand leaves its git registration behind; drop only that one so the seat is recreated.
    removeStaleWorktreeAdmin(repo, join(realpathSync(join(root, 'seats')), role));
    git(repo, 'worktree', 'add', '--detach', path, 'refs/remotes/origin/main');
    return true;
  });
  if (created) return { path, outcome: 'created' };
  // Refuse an unrelated checkout even when it is clean; do not touch its HEAD.
  assertRegisteredWorktree(repo, path);
  // Seats are always detached; a worktree on a branch here (e.g. a work moved into seats/) is someone's work.
  const onBranch = runGitCommand(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8' });
  if (onBranch.status === 0) throw new Error(`not a seat: ${path} is on branch ${onBranch.stdout.trim()}; refusing to touch it`);
  // A dirty seat must be byte-for-byte untouched, including its detached HEAD.
  // The cron line fetches the mirror before refreshing, so `behind` counts against the fetched origin/main.
  if (options.refresh && !clean(path)) { observeRefreshSkipped(path, role, 'dirty'); return { path, outcome: 'dirty' }; }
  if (!options.refresh) return { path, outcome: 'unchanged' };
  git(repo, 'fetch', 'origin');
  // Concurrent refreshes of one seat (cron and a person) serialize on the house lock; each re-checks first.
  return withLedgerLock(root, () => {
    assertRegisteredWorktree(repo, path);
    if (runGitCommand(path, ['symbolic-ref', '--quiet', 'HEAD'], { encoding: 'utf8' }).status === 0) throw new Error(`not a seat: ${path} is on a branch; refusing to touch it`);
    if (!clean(path)) { observeRefreshSkipped(path, role, 'dirty'); return { path, outcome: 'dirty' as const }; }
    // Commits made on the detached seat are not on origin/main; moving HEAD would orphan them. Treat as dirty.
    const head = git(path, 'rev-parse', 'HEAD');
    if (!mergedIntoMain(repo, head)) { observeRefreshSkipped(path, role, 'unlanded-head', head); return { path, outcome: 'dirty' as const }; }
    git(path, 'checkout', '--detach', 'refs/remotes/origin/main');
    return { path, outcome: 'refreshed' as const };
  });
}

export function hqWork(action: 'new' | 'done', value: string, nameValue: string, options: { root?: string; gh?: (args: string[]) => GhCliResult } = {}): { path: string; outcome: 'created' | 'removed' } {
  const role = roleOf(value);
  const name = workName(nameValue);
  const root = resolve(options.root ?? hqRoot());
  const repo = repository(root);
  ensureHqPrePushHook(repo);
  readLedger(root);
  const branch = `work/${role}-${name}`;
  const path = join(root, 'work', `${role}-${name}`);
  if (action === 'new') {
    if (existsSync(path)) throw new Error(`work already exists: ${path}`);
    // fetch stays outside the lock: it only moves remote-tracking refs, is idempotent and lock-retried, and the
    // cron line runs it unlocked anyway. Branch, worktree and ledger changes below are all under the lock.
    git(repo, 'fetch', 'origin');
    withLedgerLock(root, () => {
      if (existsSync(path)) throw new Error(`work already exists: ${path}`);
      mkdirSync(join(root, 'work'), { recursive: true });
      ensureSandboxIgnored(repo);
      const base = git(repo, 'rev-parse', '--verify', 'refs/remotes/origin/main');
      git(repo, 'worktree', 'add', '-b', branch, path, base);
      try {
        const sandbox = join(path, '.elanous-test');
        mkdirSync(sandbox);
        updateLedgerLocked(root, ledger => {
          ledger.sandboxes[path] = { kind: 'sandbox', path: realpathSync(sandbox), owner: role };
        });
      } catch (error) {
        // Roll back only a work that is still exactly what was just created (clean, at base, branch at base),
        // without --force and with a compare-and-delete; anything a hook or another writer added is kept.
        let untouched = false;
        // `--ignored` also sees files in the (ignored) sandbox; only the empty sandbox dir we made is invisible to it.
        try { untouched = git(path, 'rev-parse', '--verify', 'HEAD') === base && git(path, 'status', '--porcelain', '--ignored') === ''; } catch { /* unreadable: keep it */ }
        const removed = untouched ? runGitCommand(repo, ['worktree', 'remove', path], { encoding: 'utf8' }) : undefined;
        const unbranched = removed?.status === 0 ? runGitCommand(repo, ['update-ref', '-d', `refs/heads/${branch}`, base], { encoding: 'utf8' }) : undefined;
        const rolledBack = !untouched ? `work kept: it changed after creation: ${path}`
          : removed?.status !== 0 ? `work kept: ${removed?.stderr.trim()}`
          : unbranched?.status !== 0 ? `rollback incomplete; branch kept: ${unbranched?.stderr.trim()}`
          : 'rolled back';
        throw new Error(`work registration failed (${rolledBack}): ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    return { path, outcome: 'created' };
  }
  git(repo, 'fetch', 'origin');
  withLedgerLock(root, () => {
    if (!existsSync(path)) {
      // Reconcile a done that removed the worktree but failed before the ledger or branch caught up.
      if (!readLedger(root).sandboxes[path]) throw new Error(`work does not exist: ${path}`);
      // A moved worktree (`git worktree move`) is still live work on this branch: never reclaim it from here.
      // Only this work's own stale registration is cleaned below; other (maybe briefly missing) worktrees are left.
      const own = join(existsSync(dirname(path)) ? realpathSync(dirname(path)) : dirname(path), basename(path));
      const elsewhere = git(repo, 'worktree', 'list', '--porcelain').split('\n\n')
        .filter(block => block.split('\n').includes(`branch refs/heads/${branch}`))
        .map(block => block.split('\n')[0]!.slice(9))
        .find(location => location !== own);
      if (elsewhere) throw new Error(`work branch ${branch} is checked out at ${elsewhere}; refusing to reclaim ${path}`);
      const ref = runGitCommand(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { encoding: 'utf8' });
      if (ref.status !== 0) {
        // Without the branch, the only merge proof is the tip an interrupted done recorded before removing.
        const recordedEntry = readLedger(root).sandboxes[path];
        const recorded = recordedEntry?.reclaiming;
        const checkout = recordedEntry?.checkoutTip;
        if (!recorded || !judgeLandedTip(repo, branch, recorded, options.gh ?? runGhCliWithResult)
          || (checkout && (!recordedEntry.checkoutBranch || !judgeLandedTip(repo, recordedEntry.checkoutBranch, checkout, options.gh ?? runGhCliWithResult)))) {
          throw new Error(`cannot verify merge: branch ${branch} is missing; house.json entry kept: ${path}`);
        }
        updateLedgerLocked(root, ledger => { delete ledger.sandboxes[path]; });
        removeStaleWorktreeAdmin(repo, own);
        return;
      }
      const tip = ref.stdout.trim();
      if (!judgeLandedTip(repo, branch, tip, options.gh ?? runGhCliWithResult)) throw new Error(`work is not merged into origin/main: ${branch}`);
      // Same order as a normal done: the entry goes first, so a save that fails again keeps the branch (the proof).
      const entry = readLedger(root).sandboxes[path];
      updateLedgerLocked(root, ledger => { delete ledger.sandboxes[path]; });
      const deleted = runGitCommand(repo, ['update-ref', '-d', `refs/heads/${branch}`, tip], { encoding: 'utf8' });
      if (deleted.status !== 0) {
        // The branch moved after the merge check: put the registration back so done can be retried.
        updateLedgerLocked(root, ledger => { ledger.sandboxes[path] = entry; });
        throw new Error(`work branch moved after the merge check; registration kept: ${branch}: ${deleted.stderr.trim()}`);
      }
      removeStaleWorktreeAdmin(repo, own);
      return;
    }
    // Only work that `hq work new` registered is reclaimed; a hand-made worktree at the same path is not ours.
    const entry = readLedger(root).sandboxes[path];
    if (entry?.owner !== role) throw new Error(`work is not registered in house.json; refusing to remove: ${path}`);
    assertRegisteredWorktree(repo, path);
    if (!clean(path)) throw new Error(`work is dirty; refusing to remove: ${path}`);
    const ref = `refs/heads/${branch}`;
    const attached = runGitCommand(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { encoding: 'utf8' });
    const branchTip = runGitCommand(repo, ['rev-parse', '--verify', '--quiet', ref], { encoding: 'utf8' });
    // Resume: an interrupted done left the work detached at its recorded merged tip, with the branch either
    // still at that tip (stopped before the delete) or already deleted (stopped before the removal).
    const branchPresent = branchTip.status === 0;
    const head = git(path, 'rev-parse', 'HEAD');
    const resuming = attached.status === 1 && entry.reclaiming !== undefined
      && head === (entry.checkoutTip ?? entry.reclaiming)
      && (!branchPresent || branchTip.stdout.trim() === entry.reclaiming);
    if (!resuming && (attached.status !== 0 && attached.status !== 1 || !branchPresent)) throw new Error(`work branch mismatch: ${path}`);
    const ownTip = resuming ? entry.reclaiming! : branchTip.stdout.trim();
    const detached = !resuming && attached.status === 1;
    const detachedCheckout = detached || (resuming && entry.checkoutBranch === branch && entry.checkoutTip !== undefined && entry.checkoutTip !== ownTip);
    const checkoutBranch = resuming ? entry.checkoutBranch ?? branch : detached ? branch : attached.stdout.trim();
    const checkoutRef = `refs/heads/${checkoutBranch}`;
    const differentBranch = checkoutBranch !== branch;
    const tip = detached ? head : resuming && entry.checkoutTip ? entry.checkoutTip : differentBranch
      ? git(repo, 'rev-parse', '--verify', checkoutRef) : ownTip;
    if (!resuming && !detached && differentBranch && head !== tip) throw new Error(`work branch moved before the merge check: ${checkoutBranch}`);
    // The ancestor check is against origin/main, not bare HEAD (which may still point to master).
    if (!judgeLandedTip(repo, checkoutBranch, tip, options.gh ?? runGhCliWithResult)) throw new Error(`work is not merged into origin/main: ${checkoutBranch}`);
    if ((differentBranch || detachedCheckout) && tip !== ownTip && !judgeLandedTip(repo, branch, ownTip, options.gh ?? runGhCliWithResult)) throw new Error(`work is not merged into origin/main: ${branch}`);
    if (differentBranch && !resuming) {
      const current = runGitCommand(repo, ['rev-parse', '--verify', checkoutRef], { encoding: 'utf8' });
      if (current.status !== 0 || current.stdout.trim() !== tip || git(path, 'rev-parse', 'HEAD') !== tip) throw new Error(`work branch moved before removal: ${checkoutBranch}`);
    }
    // Removal order keeps every interruption resumable: record the proven checkout tip and original branch tip
    // → detach → hold the work's git locks → compare-and-delete the original branch → remove the worktree
    // → drop the registration last. A different attached branch is proven but its ref is never deleted;
    // a pre-existing detached HEAD is checked independently and never reattached on a failed removal.
    // Holding this worktree's HEAD.lock and index.lock makes git refuse every commit and `add` in it until the
    // removal ends (`worktree remove` itself does not need them), so no commit can land between the last
    // check and the removal. The locks live in the worktree's admin dir, which the removal deletes.
    updateLedgerLocked(root, ledger => { ledger.sandboxes[path] = { ...entry, reclaiming: ownTip,
      ...(differentBranch || (detachedCheckout && tip !== ownTip) ? { checkoutTip: tip, checkoutBranch } : {}) }; });
    const admin = git(path, 'rev-parse', '--absolute-git-dir');
    const held: string[] = [];
    const release = (): void => { for (const lock of held.splice(0)) rmSync(lock, { force: true }); };
    const restore = (): string => {
      release();
      const head = runGitCommand(path, ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' });
      runGitCommand(repo, ['update-ref', ref, differentBranch || detachedCheckout ? ownTip : head.status === 0 ? head.stdout.trim() : tip, ''], { encoding: 'utf8' });
      const reattached = detachedCheckout ? head.status === 0 && head.stdout.trim() === tip
        : runGitCommand(path, ['symbolic-ref', 'HEAD', checkoutRef], { encoding: 'utf8' }).status === 0;
      // If HEAD could not be restored (e.g. a stale HEAD.lock), keep `reclaiming` so the next done resumes.
      const restored = reattached ? { kind: entry.kind, path: entry.path, owner: entry.owner } : { ...entry, reclaiming: ownTip,
        ...(differentBranch || (detachedCheckout && tip !== ownTip) ? { checkoutTip: tip, checkoutBranch } : {}) };
      try { updateLedgerLocked(root, ledger => { ledger.sandboxes[path] = restored; }); return reattached ? 'registration restored' : 'left resumable'; }
      catch (error) { return `REGISTRATION NOT RESTORED (fix ${path} in house.json by hand): ${error instanceof Error ? error.message : String(error)}`; }
    };
    const fail = (message: string): never => { throw new Error(`${message}; nothing removed: ${path} · ${restore()}`); };
    if (!resuming && !detached) git(path, 'checkout', '--quiet', '--detach');
    for (const name of ['HEAD.lock', 'index.lock']) {
      const lock = join(admin, name);
      try { takeLock(lock); held.push(lock); }
      catch (error) { fail(`work is busy (another git process holds ${name}): ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (git(path, 'rev-parse', 'HEAD') !== tip) fail('work gained a commit after the merge check');
    if (branchPresent) {
      const deleted = runGitCommand(repo, ['update-ref', '-d', ref, ownTip], { encoding: 'utf8' });
      if (deleted.status !== 0) fail(`work branch moved after the merge check: ${deleted.stderr.trim()}`);
    }
    if (!clean(path)) fail('work changed during done');
    if (differentBranch) {
      const current = runGitCommand(repo, ['rev-parse', '--verify', checkoutRef], { encoding: 'utf8' });
      if (current.status !== 0 || current.stdout.trim() !== tip) fail(`work branch moved after the merge check: ${checkoutBranch}`);
    }
    // Without --force, git also refuses a worktree that became dirty after the check above.
    const removed = runGitCommand(repo, ['worktree', 'remove', path], { encoding: 'utf8' });
    if (removed.status !== 0) fail(`git worktree remove failed: ${removed.stderr.trim()}`);
    updateLedgerLocked(root, ledger => { delete ledger.sandboxes[path]; });
  });
  return { path, outcome: 'removed' };
}
