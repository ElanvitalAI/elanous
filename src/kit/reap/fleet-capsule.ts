import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';
import type { HandWtAgeDeps } from './hand-wt-age.js';
import { matchesBusyEntry } from './hygiene.js';
import { holdsRepository, missionIndex } from './mission-worktrees.js';
import { markFolderCommitOutcome, recordFolderCommitBeforeRemove, removedFoldersLedgerPath } from './removed-commit-ledger.js';
import { LOGIN } from './test-folders.js';
import { regenerableIgnored } from './worktree-reclaim.js';
import { saveFleetHeadAtHq } from './fleet-hq-save.js';

const runRecord = (path: string): boolean => path.split('/').some(n =>
  n === '.elanous' || n === '.elanous-test' || n === 'log' || n === '__pycache__' || /^tsconfig\.gate-roots\..*\.json$/u.test(n));
// Package fixtures are rebuildable, but a tool cache may hold the operator's own credentials.
const installed = (path: string): boolean => path.split('/').includes('node_modules') && !path.split('/').includes('.cache');
const secret = (path: string): boolean => !installed(path) && path.split('/').some(n =>
  LOGIN.test(n) || /^(?:\.env(?:\..*)?|.*\.(?:p8|p12)|.*credential.*)$/iu.test(n));
/** The built desktop app carries a copy of the repository, so every body that built one held «keys» for ever (12-31: 47 of 52 ended folders on one server, 36 GB).
 *  A file there that is the tracked file of the same path, byte for byte, is no secret of its own. Any other name or content is. */
const BUILT_COPY = 'apps/desktop/dist/repo/';
const copyOfTracked = (tree: string, name: string, tracked: ReadonlySet<string>): boolean => {
  if (!name.startsWith(BUILT_COPY) || !tracked.has(name.slice(BUILT_COPY.length))) return false;
  const built = join(tree, name), own = join(tree, name.slice(BUILT_COPY.length)), a = lstatSync(built), b = lstatSync(own);
  return a.isFile() && b.isFile() && a.size === b.size && readFileSync(built).equals(readFileSync(own));
};
const hash = (data: Buffer): string => createHash('sha256').update(data).digest('hex');
const rows = (s: string): string[] => s.split('\0').filter(Boolean);

type Snapshot = { head: string; files: Array<{ name: string; digest: string; size: number }> };
function inspect(tree: string, deps: HandWtAgeDeps, maxBytes: number, held: (commit: string) => boolean): Snapshot | string {
  const gitDir = lstatSync(join(tree, '.git'));
  if (!gitDir.isFile()) return 'fleet-tree-unreadable';
  for (const name of ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) {
    const state = deps.git(['rev-parse', '--git-path', name], tree);
    if (state.status || !state.stdout.trim()) return 'fleet-tree-unreadable';
    const path = state.stdout.trim();
    if (lstatSync(isAbsolute(path) ? path : join(tree, path), { throwIfNoEntry: false })) return 'fleet-merge-unfinished';
  }
  const status = deps.git(['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all'], tree);
  if (status.status) return 'fleet-tree-unreadable';
  if (status.stdout) return 'fleet-checkout-dirty';
  const inner = holdsRepository(tree, deps.git);
  if (inner !== false) return inner ? 'nested-repository' : 'fleet-tree-unreadable';
  const head = deps.git(['rev-parse', '--verify', 'HEAD'], tree);
  if (head.status || !head.stdout.trim()) return 'fleet-tree-unreadable';
  // On most spots the source comes from a mirror folder on the same server, so no such folder ever went (01-01). Where HQ said it holds this commit,
  // the origin proves nothing more.
  const remote = deps.git(['remote', 'get-url', 'origin'], tree);
  if (!held(head.stdout.trim()) && (remote.status || !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)[^\s]+$/iu.test(remote.stdout.trim()))) return 'origin-unasked';
  const tracked = deps.git(['ls-files', '-z'], tree);
  const flags = deps.git(['ls-files', '-v', '-z'], tree);
  const ignored = deps.git(['ls-files', '--others', '--ignored', '--exclude-standard', '-z'], tree);
  if (tracked.status || flags.status || ignored.status) return 'fleet-tree-unreadable';
  if (rows(flags.stdout).some(row => /^[a-z] /u.test(row) || row.startsWith('S '))) return 'fleet-hidden-index';
  const trackedNames = rows(tracked.stdout), inTree = new Set(trackedNames);
  if (rows(ignored.stdout).some(name => secret(name) && !copyOfTracked(tree, name, inTree))) return 'login or key file';
  const trackedSecrets = trackedNames.filter(secret);
  if (trackedSecrets.length) {
    const main = deps.git(['ls-tree', '-r', '-z', '--name-only', 'refs/remotes/origin/main'], tree);
    if (main.status) return 'fleet-main-unreadable';
    const names = new Set(rows(main.stdout));
    if (trackedSecrets.some(name => !names.has(name))) return 'login or key file';
  }
  const files: Snapshot['files'] = []; let size = 0;
  for (const name of rows(ignored.stdout)) {
    if (regenerableIgnored(name)) continue;
    if (!runRecord(name)) return 'ignored-files';
    const st = lstatSync(join(tree, name));
    if (st.isSymbolicLink()) continue;
    if (!st.isFile() || st.nlink !== 1) return 'ignored-unreadable';
    size += st.size;
    if (size > maxBytes) return 'salvage-too-large';
    const data = readFileSync(join(tree, name));
    if (data.length !== st.size) return 'ignored-unreadable';
    files.push({ name, digest: hash(data), size: data.length });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { head: head.stdout.trim(), files };
}

function archive(tree: string, path: string, snapshot: Snapshot): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(path, 'wx', 0o600);
    const tar = spawnSync('tar', ['-czf', '-', '-C', tree, '--null', '-T', '-'], {
      input: snapshot.files.map(f => `${f.name}\0`).join(''), stdio: ['pipe', fd, 'pipe'],
    });
    closeSync(fd); fd = undefined;
    if (tar.status !== 0) return false;
    if (spawnSync('tar', ['-tzf', path], { stdio: 'ignore' }).status !== 0) return false;
    for (const f of snapshot.files) {
      const read = spawnSync('tar', ['-xOzf', path, '--', f.name], { maxBuffer: f.size + 1 });
      if (read.status !== 0 || hash(read.stdout) !== f.digest) return false;
    }
    return true;
  } catch { return false; } finally { if (fd !== undefined) closeSync(fd); }
}

export function reapFleetCapsules(o: {
  fleet: string; stateRoot: string; cutoff: number; apply: boolean; cap: number; maxBytes: number;
  busy: readonly string[]; deps: HandWtAgeDeps; removed: string[]; removedCommits?: { folder: string; commit: string }[];
  keep: (why: string) => void; onOriginUnasked?: (folder: string) => void; mayGo: (tree: string, version: string) => boolean; listPresent: boolean;
  /** a file inside changed after the cutoff · null = could not be read */ recent: (tree: string, cutoff: number) => boolean | null;
}): void {
  let entries;
  try { entries = readdirSync(o.fleet, { withFileTypes: true }); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') o.keep('fleet-root-unreadable'); return; }
  let silent = false; // HQ did not answer in this pass: it is asked once, not once per folder
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^fc-[a-zA-Z0-9_-]+$/u.test(entry.name)) continue;
    const batch = join(o.fleet, entry.name), tree = join(batch, 'tree'), pidPath = join(batch, 'launch.pid');
    if (!lstatSync(tree, { throwIfNoEntry: false })) continue; // its tree went before, the records stay
    if (!existsSync(pidPath)) { o.keep('fleet-pid-unreadable'); continue; }
    const judge = (): Snapshot | string => {
      if (!existsSync(tree) || !lstatSync(tree).isDirectory() || realpathSync(tree) !== tree) return 'fleet-tree-unreadable';
      const records = missionIndex(o.stateRoot);
      if (!records) return 'mission-status-unreadable';
      for (const [cwd, record] of records) {
        if (cwd !== batch && !cwd.startsWith(`${batch}/`)) continue;
        if (record.status === 'running') return 'mission-running';
        if (!['completed', 'done', 'failed', 'cancelled', 'timeout'].includes(record.status)) return 'mission-status-unreadable';
      }
      if (!lstatSync(pidPath).isFile()) return 'fleet-pid-unreadable';
      const pidText = readFileSync(pidPath, 'utf8').trim();
      if (!/^[1-9][0-9]*$/u.test(pidText)) return 'fleet-pid-unreadable';
      try { process.kill(Number(pidText), 0); return 'fleet-pid-in-use'; } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EPERM') return 'fleet-pid-in-use';
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') return 'fleet-pid-unreadable';
      }
      if (lstatSync(pidPath).mtimeMs > o.cutoff || lstatSync(tree).mtimeMs > o.cutoff) return 'recent';
      // The folder's own time stands still when a file deeper in it is mended (#54760: two open pull requests had been mended 20 minutes before).
      const recent = o.recent(tree, o.cutoff);
      if (recent !== false) return recent === null ? 'mtime-unreadable' : 'recent';
      if (o.deps.busyPaths().some(b => matchesBusyEntry(tree, b))) return 'busy';
      return inspect(tree, o.deps, o.maxBytes, id => o.deps.heldAtHq?.(o.stateRoot, id) ?? false);
    };
    try {
      if (o.removed.length >= o.cap) { o.keep('run-cap'); continue; }
      if (o.busy.some(b => matchesBusyEntry(tree, b))) { o.keep('busy'); continue; }
      const first = judge();
      if (typeof first === 'string') { if (first === 'origin-unasked') o.onOriginUnasked?.(tree); o.keep(first); continue; }
      if (!o.listPresent && o.apply) { o.keep('not-listed-before'); continue; }
      if (!o.mayGo(tree, hash(Buffer.from(JSON.stringify(first))))) continue;
      if (!o.apply) { o.removed.push(tree); continue; }
      const out = join(batch, 'kept-logs.tgz');
      if (existsSync(out)) { o.keep('archive-exists'); continue; }
      // Nothing was removed yet: the copy this pass just made goes, or the next pass would find it and keep the tree for ever.
      const stays = (why: string): void => { rmSync(out, { force: true }); o.keep(why); };
      if (!archive(tree, out, first)) { stays('archive-failed'); continue; }
      const last = judge();
      if (typeof last === 'string') { stays(last); continue; }
      if (JSON.stringify(first) !== JSON.stringify(last)) { stays('changed-during-salvage'); continue; }
      // HQ-HOLDS-IT-OR-IT-STAYS: a branch at the forge is no longer enough (it can be deleted there). HQ said it holds this commit when it asked the server
      // (kept-at-hq.ts), or it is asked now. No answer keeps the folder.
      let where = o.deps.heldAtHq?.(o.stateRoot, last.head) ? `hq:${last.head}` : null;
      if (!where) {
        if (silent) { stays('hq-no-answer'); continue; }
        const saved = saveFleetHeadAtHq(tree, last.head, { transport: o.deps.hqBundleTransport, host: o.deps.hqHost?.() });
        if (!saved.ok) { silent = saved.why === 'hq-no-answer'; stays(saved.why); continue; }
        where = saved.where;
      }
      // Transfer can take time: repeat all guards after HQ answers, not just HEAD.
      const confirmed = judge();
      if (typeof confirmed === 'string') { stays(confirmed); continue; }
      if (JSON.stringify(last) !== JSON.stringify(confirmed)) { stays('changed-during-salvage'); continue; }
      const ledgerPath = removedFoldersLedgerPath(o.stateRoot);
      const recorded = recordFolderCommitBeforeRemove(ledgerPath, {
        folder: tree, commit: last.head, where, by: 'fleet-capsule', at: o.deps.now().toISOString(),
      });
      if (!recorded.ok) { stays(recorded.why); continue; }
      const headNow = o.deps.git(['rev-parse', '--verify', 'HEAD'], tree);
      if (headNow.status !== 0 || headNow.stdout.trim() !== last.head) {
        markFolderCommitOutcome(ledgerPath, { folder: tree, commit: last.head, ok: false, error: 'head-changed' });
        stays('head-changed');
        continue;
      }
      const removeFailed = o.deps.git(['worktree', 'remove', tree], tree).status !== 0 || existsSync(tree);
      markFolderCommitOutcome(ledgerPath, { folder: tree, commit: last.head, ok: !removeFailed, ...(removeFailed ? { error: 'remove-failed' } : {}) });
      if (removeFailed) { o.keep('remove-failed'); continue; } // files may be gone: the copy stays
      o.removedCommits?.push({ folder: tree, commit: last.head });
      o.removed.push(tree);
    } catch { o.keep('fleet-tree-unreadable'); }
  }
}

/** The commits of ended fleet checkouts, for HQ's round (kept-at-hq.ts): HQ says which it holds, and only then does a checkout go. */
export function endedFleetHeads(fleet: string, git: (tree: string, args: string[]) => string): string[] {
  let names: string[];
  try { names = readdirSync(fleet).filter(n => /^fc-[a-zA-Z0-9_-]+$/u.test(n)); } catch { return []; }
  return [...new Set(names.flatMap(name => {
    const tree = join(fleet, name, 'tree');
    try {
      if (!lstatSync(join(tree, '.git')).isFile()) return [];
      const pid = readFileSync(join(fleet, name, 'launch.pid'), 'utf8').trim();
      if (!/^[1-9][0-9]*$/u.test(pid)) return [];
      try { process.kill(Number(pid), 0); return []; } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ESRCH') return []; }
      const id = git(tree, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
      return /^[0-9a-f]{40}$/u.test(id) ? [id] : [];
    } catch { return []; } // no checkout, or its records cannot be read: the clean-up keeps it for that reason
  }))];
}
