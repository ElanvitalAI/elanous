import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { isInside, type HandWorktree } from './index.js';

// A pathname is not an identity. Keep the directory chain and marker identity observed during
// discovery out of the caller-controlled HandWorktree object; unknown objects fail closed.
type TreeIdentity = { hand: string; root: string; chain: string; marker: string };
const identities = new WeakMap<HandWorktree, TreeIdentity>();
function pathIdentity(hand: string, root: string, path: string): TreeIdentity {
  const realHand = trustedHandDir(hand, root);
  const target = resolve(path);
  if (!isInside(target, resolve(hand)) || target === resolve(hand)) throw new Error('worktree outside hand folder — refused');
  const parts = relative(resolve(root), target).split('/');
  let current = resolve(root);
  const stamps: string[] = [];
  for (const part of ['.', ...parts]) {
    current = resolve(current, part);
    const st = lstatSync(current);
    if (!st.isDirectory() || st.isSymbolicLink()) throw new Error('worktree path changed or contains a link — refused');
    stamps.push(`${st.dev}:${st.ino}`);
  }
  const real = realpathSync(target);
  if (!isInside(real, realHand) || real === realHand || real !== join(realHand, relative(resolve(hand), target)))
    throw new Error('worktree resolves outside hand folder — refused');
  const marker = lstatSync(join(target, '.git'));
  if (!marker.isFile() || marker.isSymbolicLink()) throw new Error('worktree marker changed — refused');
  return { hand: resolve(hand), root: resolve(root), chain: stamps.join('/'), marker: `${marker.dev}:${marker.ino}:${readFileSync(join(target, '.git'), 'utf8')}` };
}
function assertIdentity(wt: HandWorktree, expected: TreeIdentity): void {
  const now = pathIdentity(expected.hand, expected.root, wt.path);
  if (now.chain !== expected.chain || now.marker !== expected.marker) throw new Error('worktree identity changed — refused');
}

const git = (cwd: string, args: readonly string[], timeoutMs?: number): { ok: boolean; out: string; err: string } => {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', ...(timeoutMs ? { timeout: timeoutMs } : {}) });
  return { ok: r.status === 0, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? '').trim() };
};
const must = (cwd: string, args: readonly string[]): string => {
  const r = git(cwd, args);
  if (!r.ok) throw new Error(`git ${args[0]}: ${r.err.split('\n')[0] ?? 'failed'}`);
  return r.out;
};

/** Worktrees under `dir`: folders whose `.git` is a FILE (a linked worktree marker), walked a few levels (no node_modules).
 *  Symbolic links are never followed and every hit must really sit inside `dir` (realpath) — a link out of the hand's folder
 *  can never point the ritual at another tree (Terra #40824 must-fix 2). */
/** Options for readers that never remove a tree (kit/feature-overlap): `branch` picks the trees to read BEFORE any git call
 *  (the branch comes from the worktree's own HEAD file) · `light` reads head ⊕ branch only (no status · no --ignored · no ahead
 *  count — dirty / ignored read as true, unpushed as 1: the conservative values) · `timeoutMs` bounds each git call.
 *  LOOP-TICK-ORPHANS (11-30): the train-manager tick described ~600 hand worktrees × 5 git calls (status --ignored included)
 *  per claim and never finished inside its 10-minute node timeout. */
export interface FindWorktreesOpts { readonly branch?: (branch: string) => boolean; readonly light?: boolean; readonly timeoutMs?: number }

/** The branch a linked worktree has checked out, read from its HEAD file (`.git` = `gitdir: <dir>` → `<dir>/HEAD`) — no git
 *  process. null = detached, unreadable or not a branch. */
export function worktreeBranchFromFiles(path: string): string | null {
  try {
    const marker = readFileSync(join(path, '.git'), 'utf8').trim();
    if (!marker.startsWith('gitdir:')) return null;
    const gitdir = resolve(path, marker.slice('gitdir:'.length).trim());
    const head = readFileSync(join(gitdir, 'HEAD'), 'utf8').trim();
    return head.startsWith('ref: refs/heads/') ? head.slice('ref: refs/heads/'.length) : null;
  } catch { return null; }
}

export function findWorktrees(dir: string, depth: number, trustedRoot: string, opts: FindWorktreesOpts = {}): HandWorktree[] {
  const out: HandWorktree[] = [];
  const realDir = trustedHandDir(dir, trustedRoot);
  const walk = (d: string, left: number): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      if (n === 'node_modules' || n === '.git') continue;
      const p = join(d, n);
      let isDir = false; try { const st = lstatSync(p); isDir = st.isDirectory() && !st.isSymbolicLink(); } catch { isDir = false; }
      if (!isDir) continue;
      let real = ''; try { real = realpathSync(p); } catch { continue; }
      if (!isInside(real, realDir) || real === realDir) continue;
      const marker = join(p, '.git');
      let linked = false; try { const m = lstatSync(marker); linked = m.isFile() && !m.isSymbolicLink() && readFileSync(marker, 'utf8').startsWith('gitdir:'); } catch { linked = false; }
      if (linked) {
        if (opts.branch) { const b = worktreeBranchFromFiles(p); if (!b || !opts.branch(b)) continue; }
        const identity = pathIdentity(dir, trustedRoot, p);
        const wt = opts.light ? describeWorktreeLight(p, opts.timeoutMs) : describeWorktree(p, opts.timeoutMs);
        if (wt) { assertIdentity(wt, identity); identities.set(wt, identity); out.push(wt); }
        continue;
      }
      if (left > 1) walk(p, left - 1);
    }
  };
  walk(dir, depth);
  return out;
}

/** The hand folder's real path, checked against the TRUSTED seats root (Terra #40826 r2): the folder must sit inside the root,
 *  be a real directory (not a link) and reach the root with no link on the way (realpath = root realpath + the same relative
 *  path). Anything else throws — the ritual then clears nothing (partial). */
export function trustedHandDir(dir: string, trustedRoot: string): string {
  const root = resolve(trustedRoot); const d = resolve(dir);
  if (!isInside(d, root) || d === root) throw new Error(`hand folder ${d} is not inside the seats root ${root}`);
  const st = lstatSync(d);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`hand folder ${d} is a link or not a directory — refused`);
  const realRoot = realpathSync(root); const real = realpathSync(d);
  if (real !== join(realRoot, relative(root, d))) throw new Error(`hand folder ${d} resolves to ${real}, outside the seats root ${realRoot} — refused`);
  return real;
}

function describeWorktreeLight(path: string, timeoutMs?: number): HandWorktree | null {
  const head = git(path, ['rev-parse', 'HEAD'], timeoutMs);
  if (!head.ok) return null;
  const branch = git(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], timeoutMs);
  return { path, branch: branch.ok && branch.out ? branch.out : null, head: head.out, dirty: true, unpushed: 1, ignored: true };
}

function describeWorktree(path: string, timeoutMs?: number): HandWorktree | null {
  const head = git(path, ['rev-parse', 'HEAD'], timeoutMs);
  if (!head.ok) return null;
  const branch = git(path, ['symbolic-ref', '--quiet', '--short', 'HEAD'], timeoutMs);
  const status = git(path, ['status', '--porcelain'], timeoutMs);
  const withIgnored = git(path, ['status', '--porcelain', '--ignored'], timeoutMs);
  const ahead = git(path, ['rev-list', '--count', 'HEAD', '--not', '--remotes'], timeoutMs);
  return { path, branch: branch.ok && branch.out ? branch.out : null, head: head.out, dirty: !status.ok || status.out.length > 0, unpushed: ahead.ok ? Number(ahead.out) || 0 : 1,
    ignored: !withIgnored.ok || withIgnored.out.split('\n').some((l) => l.startsWith('!! ')) };
}

/** ② keep the tree's work: commit what is unsaved (no hooks), then a local branch at HEAD. Returns the kept sha. */
export function archiveWorktree(wt: HandWorktree, branch: string, message: string): string {
  if (wt.dirty) {
    must(wt.path, ['add', '-A']);
    must(wt.path, ['-c', 'user.name=elanous hand-release', '-c', 'user.email=hand-release@elanous.invalid', 'commit', '--no-verify', '-q', '-m', message]);
  }
  must(wt.path, ['branch', branch, 'HEAD']);
  return must(wt.path, ['rev-parse', 'HEAD']);
}

export function removeLinkedWorktree(wt: HandWorktree): void {
  const identity = identities.get(wt);
  if (!identity) throw new Error('worktree was not securely discovered — refused');
  assertIdentity(wt, identity);
  const common = resolve(wt.path, must(wt.path, ['rev-parse', '--git-common-dir']));
  assertIdentity(wt, identity);
  // Git accepts only pathnames, not a pinned directory fd: a hostile writer can still swap
  // a component after this last check and before/during git's removal. This narrows the
  // TOCTOU window; it does NOT make deletion safe against a concurrent path attacker.
  const r = spawnSync('git', [`--git-dir=${common}`, 'worktree', 'remove', '--force', wt.path], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git worktree remove: ${String(r.stderr ?? '').trim().split('\n')[0] ?? 'failed'}`);
}
