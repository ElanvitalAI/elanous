// kit/reap/worktree-reclaim — WORKTREE-CHURN-FSEVENTS (P0 · 대표 12-09 09:3x «워크트리 등 환경적인 것도 같이 · 몸 종류별 worktree 회수»).
//
// S: 12-09 09:3x HQ — repo.git holds 260 worktrees (125 under seats/OP/.claude/wt alone · each checkout ≈ 30k files) and fseventsd ran at
//    118–186 % CPU; a hand cleanup of 39 trees changed nothing because hands kept adding trees. hands/ trees have their own gc
//    (`eln hand workspace gc --worktrees`) — seat-local trees (Claude OP · seats' .claude/wt · state worktrees) had no reclaimer at all.
// C: every new checkout writes ~30k files (one fseventsd burst) and every forgotten tree stays watched; nothing judged «this tree's
//    work is over».
// Q: which trees can go back without ever touching live work?
// A: a tree goes back only when ALL hold — not a seat's own root, not locked, no process has its cwd inside it, no tracked change
//    (`git status --porcelain --untracked-files=no` empty), its HEAD is already in origin/main (merged), and it is older than
//    min_age_h. Removal = `git worktree remove` (never --force: git itself refuses a dirty tree). Oldest first · at most
//    max_per_run per run. Every decision is one row in the guardian's ledger (kept · why / removed).
//
// 세 얼굴: 관측 = <stateRoot>/loop-agents/guardian/worktree-reclaim.jsonl ⊕ the world row «worktrees N / max» / 판단 근거 =
//   graphs/policies/guardian-world-rows.yaml worktrees: / 수복과 인계 = git worktree remove (the branch and its commits stay — re-add
//   restores the tree) · a tree kept for a reason stays with that reason in the row.

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFileSync, closeSync, constants, ftruncateSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

export interface WorktreeFact {
  readonly path: string; readonly head: string | null; readonly branch: string | null; readonly locked: boolean;
  readonly mtimeMs: number | null; readonly dirty: boolean | null; readonly merged: boolean | null; readonly inUse: boolean | null;
}
export interface WorktreeReclaimPolicy { readonly minAgeH: number; readonly maxPerRun: number; readonly keepPrefixes: readonly string[]; readonly countMax: number }
export type WorktreeVerdict = { readonly reclaim: true } | { readonly reclaim: false; readonly why: string };

/** Pure: may this tree go back now? Unknown facts (null) keep the tree. */
export function judgeWorktree(w: WorktreeFact, nowMs: number, p: WorktreeReclaimPolicy): WorktreeVerdict {
  if (p.keepPrefixes.some(k => w.path === k || w.path === k.replace(/\/+$/u, ''))) return { reclaim: false, why: 'seat root' };
  if (w.locked) return { reclaim: false, why: 'locked' };
  if (w.inUse !== false) return { reclaim: false, why: w.inUse === null ? 'process cwd unknown' : 'a process works in it' };
  if (w.dirty !== false) return { reclaim: false, why: w.dirty === null ? 'status unknown' : 'tracked changes' };
  if (w.merged !== true) return { reclaim: false, why: w.merged === null ? 'merge unknown' : 'HEAD not in origin/main' };
  if (w.mtimeMs === null || nowMs - w.mtimeMs < p.minAgeH * 3_600_000) return { reclaim: false, why: `younger than ${p.minAgeH}h` };
  return { reclaim: true };
}

/** Pure: `git worktree list --porcelain` → trees (path · head · branch · locked). */
export function parsePorcelain(text: string): Array<Pick<WorktreeFact, 'path' | 'head' | 'branch' | 'locked'>> {
  const out: Array<{ path: string; head: string | null; branch: string | null; locked: boolean }> = [];
  for (const block of text.split(/\n\n+/u)) {
    const lines = block.split('\n');
    const wt = lines.find(l => l.startsWith('worktree '));
    if (!wt) continue;
    const head = lines.find(l => l.startsWith('HEAD '))?.slice(5) ?? null;
    const branch = lines.find(l => l.startsWith('branch '))?.slice(7) ?? null;
    if (lines.includes('bare')) continue;
    out.push({ path: wt.slice(9), head, branch, locked: lines.some(l => l === 'locked' || l.startsWith('locked ')) });
  }
  return out;
}

/** Pure: is `dir` (or a parent of a process cwd) — a cwd inside the tree counts. */
export const cwdInside = (cwds: readonly string[], dir: string): boolean => cwds.some(c => c === dir || c.startsWith(`${dir}/`));

// ── live (git ⊕ lsof · read-only until --apply) ─────────────────────────────────────────────────────────────────────────
const git = (cwd: string, args: readonly string[], timeoutMs = 20_000, readOnly = false): { ok: boolean; out: string } => {
  const prefix = readOnly ? ['--no-optional-locks', '-C', cwd] : ['-C', cwd];
  const r = spawnSync('git', [...prefix, ...args], { encoding: 'utf8', timeout: timeoutMs });
  return { ok: r.status === 0, out: String(r.stdout ?? '') };
};
export const worktreeReclaimLedger = (stateRoot: string): string => join(stateRoot, 'loop-agents', 'guardian', 'worktree-reclaim.jsonl');
/** The trees of one repo (porcelain) — the count the world row reads (cheap: one git call). */
export function listWorktrees(repoGit: string): Array<Pick<WorktreeFact, 'path' | 'head' | 'branch' | 'locked'>> {
  const r = git(repoGit, ['worktree', 'list', '--porcelain'], 20_000, true);
  if (!r.ok) throw new Error(`git worktree list failed in ${repoGit}`);
  return parsePorcelain(r.out);
}
/** Pure: the absolute paths named on `ps` command lines — a process that runs a file of a tree uses that tree wherever its cwd is. */
export const commandPaths = (ps: string): string[] => [...new Set(ps.split(/[\s="']+/u).filter(t => t.startsWith('/') && t.length > 1))];
/** Every place a process of this host stands in or has a file open (lsof), or runs from (ps command line) · null = unknown (then nothing is reclaimed). */
export function processCwds(_strict = false): string[] | null {
  const ps = spawnSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (ps.status !== 0 || !ps.stdout) return null;
  const r = spawnSync('lsof', ['-nP', '-Fn'], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || r.error) return null;
  return [...String(r.stdout ?? '').split('\n').filter(l => l.startsWith('n/')).map(l => l.slice(1)), ...commandPaths(ps.stdout)];
}
/** Is the tree's work already in origin/main? An ancestor — or (squash landing) every file the branch changed since its merge base
 *  is byte-identical in origin/main now. A file main changed again after the landing differs → «not merged» (the tree is kept). */
export function contentInMain(repoGit: string, head: string, originMain: string): boolean | null {
  const anc = spawnSync('git', ['--no-optional-locks', '-C', repoGit, 'merge-base', '--is-ancestor', head, originMain], { timeout: 20_000 }).status;
  if (anc === 0) return true;
  if (anc !== 1) return null;
  const base = git(repoGit, ['merge-base', head, originMain], 20_000, true);
  if (!base.ok) return null;
  const files = git(repoGit, ['diff', '--name-only', base.out.trim(), head], 20_000, true);
  if (!files.ok) return null;
  const list = files.out.split('\n').filter(Boolean);
  if (!list.length) return true;
  const same = spawnSync('git', ['--no-optional-locks', '-C', repoGit, 'diff', '--quiet', head, originMain, '--', ...list.slice(0, 400)], { timeout: 30_000 }).status;
  return list.length > 400 ? null : same === 0 ? true : same === 1 ? false : null;
}

/** True when `head` is explicitly in merged PR heads OR its diff/ancestry is already in `originMain`. */
export function isMergedWorktree(
  repoGit: string,
  head: string,
  originMain: string,
  mergedHeads?: ReadonlySet<string>,
): boolean | null {
  if (mergedHeads?.has(head)) return true;
  return contentInMain(repoGit, head, originMain);
}

interface WorktreeSalvage { readonly head: string; readonly bundle: string; readonly shallow?: string }
export interface ReclaimRun { readonly repoGit?: string; readonly salvaged?: readonly WorktreeSalvage[]; readonly at: string; readonly total: number; readonly judged: number; readonly removed: readonly string[]; readonly kept: Readonly<Record<string, number>>; readonly apply: boolean }
// WORKTREE-RECLAIM-NEVER-REMOVED: git calls a tree with ignored files clean and `worktree remove` deletes them without a word. Only what a
// build or a debug run writes again may go that way; anything else keeps the tree until someone looks.
const REGENERABLE = new Set(['node_modules', 'dist', '.next', '__pycache__', '.elanous-test']);
/** Ignored files that are neither regenerable nor a debug log (first few) · null = unreadable (the tree is kept). */
export function ignoredWork(tree: string, statusIgnored: string): string[] | null {
  const found: string[] = [];
  const walk = (rel: string): void => {
    if (found.length >= 3 || REGENERABLE.has(basename(rel))) return;
    const st = lstatSync(join(tree, rel));
    if (st.isSymbolicLink()) return; // a link holds nothing of its own (`log/latest`)
    if (st.isDirectory()) { for (const n of readdirSync(join(tree, rel))) walk(join(rel, n)); return; }
    if (!/\.(log|tsbuildinfo)$/u.test(rel)) found.push(rel);
  };
  try {
    for (const l of statusIgnored.split('\0')) if (l.startsWith('!! ')) walk(l.slice(3).replace(/\/$/u, ''));
    return found;
  } catch { return null; }
}

/** Pure: the run removed nothing because no process cwd could be read — it never judged a tree. */
export const reclaimBlind = (r: Pick<ReclaimRun, 'removed' | 'kept'>): boolean => r.removed.length === 0 && (r.kept['process cwd unknown'] ?? 0) > 0;
export interface ReclaimWorktreesInput {
  /** LISTED-BEFORE-DELETED: a tree goes only when an earlier list named it. */
  readonly list?: import('./listed-first.js').DeletionList;
  readonly repoGit: string;
  readonly originMain: string;
  readonly stateRoot: string;
  readonly policy: WorktreeReclaimPolicy;
  readonly apply: boolean;
  readonly nowMs: number;
  /** Producer allowlist and verified open PR heads for the off-HQ pass. Null protection fails closed. */
  readonly source?: {
    readonly home: string;
    readonly salvageDir: string;
    readonly gitTimeoutMs: number;
    readonly pathPatterns: readonly string[];
    readonly openHeads: ReadonlySet<string> | null;
  };
  /** Optional merged PR head SHAs (`PR head ⊂ merged`) in addition to `origin/main` ancestry/content. */
  readonly mergedHeads?: ReadonlySet<string>;
  /** Optional live-cwd reader override (defaults to host-wide `processCwds`). */
  readonly cwds?: () => readonly string[] | null;
  /** Optional remover override for testing write/remove failure paths (defaults to `git worktree remove`). */
  readonly removeWorktree?: (repoGit: string, wtPath: string) => boolean;
}
const canonicalPath = (p: string): string => {
  let cur = resolve(p);
  const tail: string[] = [];
  while (true) {
    try { return join(realpathSync(cur), ...tail); } catch {
      const parent = dirname(cur);
      if (parent === cur) return resolve(p);
      tail.unshift(basename(cur));
      cur = parent;
    }
  }
};

function salvageHead(tree: string, head: string, dir: string, timeoutMs: number): WorktreeSalvage | null {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(head)) return null;
  let staging: string | undefined;
  try {
    const info = git(tree, ['rev-parse', '--is-shallow-repository'], timeoutMs, true);
    if (!info.ok) return null;
    const shallowFile = info.out.trim() === 'true'
      ? git(tree, ['rev-parse', '--path-format=absolute', '--git-path', 'shallow'], timeoutMs, true).out.trim()
      : null;
    const shallow = shallowFile ? readFileSync(shallowFile, 'utf8') : null;
    if (info.out.trim() !== 'false' && !shallow) return null;
    const key = shallow ? `${head}-${createHash('sha256').update(shallow).digest('hex')}` : head;
    const saved = join(dir, key);
    const bundle = join(saved, 'head.bundle');
    const boundary = join(saved, 'shallow');
    const result = { head, bundle, ...(shallow ? { shallow: boundary } : {}) };
    const verified = (file: string) =>
      git(tree, ['bundle', 'list-heads', file, 'HEAD'], timeoutMs).out.trim() === `${head} HEAD`
      && git(tree, ['bundle', 'verify', file], timeoutMs).ok;
    if (verified(bundle) && (!shallow || readFileSync(boundary, 'utf8') === shallow)) return result;

    mkdirSync(dir, { recursive: true });
    staging = mkdtempSync(join(dir, '.pending-'));
    const pending = join(staging, 'head.bundle');
    if (!git(tree, ['bundle', 'create', pending, 'HEAD'], timeoutMs).ok || !verified(pending)) return null;
    if (shallowFile && readFileSync(shallowFile, 'utf8') !== shallow) return null;
    // Git bundles omit shallow boundaries. Restore by copying this sidecar to .git/shallow before fetching HEAD.
    if (shallow) writeFileSync(join(staging, 'shallow'), shallow, { flush: true });
    const fd = openSync(pending, 'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(staging, saved);
    staging = undefined;
    return result;
  } catch {
    return null;
  } finally {
    if (staging) {
      try { rmSync(staging, { recursive: true, force: true }); } catch { /* no checkout was removed */ }
    }
  }
}

let reclaimFlock: ((fd: number, op: number) => number) | undefined;
// Keep this inode for the life of the repository. Removing it would allow two holders on different inodes.
function reclaimLock(repoGit: string): () => void {
  if (process.platform === 'win32') throw new Error('worktree reclaim lock unavailable on Windows');
  const common = git(repoGit, ['rev-parse', '--path-format=absolute', '--git-common-dir'], 20_000, true);
  if (!common.ok || !common.out.trim()) throw new Error('worktree reclaim lock: git common directory unavailable');
  const { dlopen, FFIType } = require('bun:ffi') as typeof import('bun:ffi');
  const arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch;
  const libraries = process.platform === 'darwin' ? ['/usr/lib/libSystem.B.dylib'] : ['libc.so.6', `libc.musl-${arch}.so.1`, `/lib/ld-musl-${arch}.so.1`];
  if (!reclaimFlock) for (const library of libraries) {
    try { reclaimFlock = dlopen(library, { flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 } }).symbols.flock; break; } catch { /* try next libc */ }
  }
  if (!reclaimFlock) throw new Error('worktree reclaim lock: flock unavailable');
  const path = join(realpathSync(common.out.trim()), 'elanous-worktree-reclaim.lock');
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    if (reclaimFlock(fd, 2 | 4) !== 0) {
      const owner = readFileSync(path, 'utf8').trim() || 'unknown owner';
      throw new Error(`worktree reclaim already running or lock unavailable: ${owner}`);
    }
    ftruncateSync(fd, 0);
    writeSync(fd, `pid ${process.pid}\n`);
    return () => closeSync(fd);
  } catch (error) { closeSync(fd); throw error; }
}

/** Judge the oldest trees (≤ max_per_run removals) and, with apply, `git worktree remove` each one that may go. One ledger row per run. */
export function reclaimWorktrees(i: ReclaimWorktreesInput): ReclaimRun {
  const release = reclaimLock(i.repoGit);
  try { return reclaimWorktreesLocked(i); } finally { release(); }
}

function reclaimWorktreesLocked(i: ReclaimWorktreesInput): ReclaimRun {
  const trees = listWorktrees(i.repoGit);
  const source = i.source;
  const home = source ? canonicalPath(source.home) : '';
  const producerPatterns = source?.pathPatterns.map(pattern => new Bun.Glob(pattern)) ?? [];
  const repoRoot = source ? canonicalPath(basename(i.repoGit) === '.git' ? dirname(i.repoGit) : i.repoGit) : '';
  const registered = source ? trees.filter(t => {
    const path = canonicalPath(t.path);
    const name = relative(home, path);
    const registeredName = relative(resolve(source.home), resolve(t.path));
    return path !== repoRoot && name === registeredName && !name.startsWith('../')
      && producerPatterns.some(pattern => pattern.match(name));
  }) : trees;
  const readCwds = i.cwds ?? (() => processCwds(Boolean(source)));
  const rawCwds = readCwds();
  const cwds = rawCwds === null ? null : rawCwds.map(canonicalPath);
  const keepPrefixes = i.policy.keepPrefixes.map(canonicalPath);
  const policy: WorktreeReclaimPolicy = { ...i.policy, keepPrefixes };
  const mainRoot = basename(i.repoGit) === '.git' ? canonicalPath(dirname(i.repoGit)) : null;
  // last touch = the newest of the tree root and its git admin dir's index / HEAD (a commit, checkout or add moves them — an edit deep in
  // the tree with no git op does not, which is why the dirty and merged checks below still decide)
  const touched = (path: string): number | null => {
    const ts: number[] = [];
    try { ts.push(statSync(path).mtimeMs); } catch { return null; }
    try {
      const rawGd = /^gitdir: (.+)$/mu.exec(readFileSync(join(path, '.git'), 'utf8'))?.[1]?.trim();
      const gd = rawGd ? resolve(path, rawGd) : null;
      if (gd) for (const f of ['index', 'HEAD']) { try { ts.push(statSync(join(gd, f)).mtimeMs); } catch { /* none */ } }
    } catch { /* a main checkout */ }
    return Math.max(...ts);
  };
  const withTime = registered.map(t => ({ ...t, path: canonicalPath(t.path), mtimeMs: touched(t.path) }))
    .filter(t => t.mtimeMs !== null).sort((a, b) => a.mtimeMs! - b.mtimeMs!);
  const salvaged: WorktreeSalvage[] = [];
  const removed: string[] = []; const kept: Record<string, number> = {}; let judged = 0;
  for (const t of withTime) {
    if (removed.length >= policy.maxPerRun) break;
    judged++;
    if (mainRoot && t.path === mainRoot) { kept['main checkout'] = (kept['main checkout'] ?? 0) + 1; continue; }
    // cheap checks first — git is asked only for a tree that is old, unlocked and idle
    const pre = judgeWorktree({ ...t, inUse: cwds === null ? null : cwdInside(cwds, t.path), dirty: false, merged: true }, i.nowMs, policy);
    if (!pre.reclaim) { kept[pre.why] = (kept[pre.why] ?? 0) + 1; continue; }
    if (i.source && !i.source.openHeads) { kept['open PRs unknown'] = withTime.length; break; }
    if (i.source) {
      if (!t.head) { kept['HEAD unknown'] = (kept['HEAD unknown'] ?? 0) + 1; continue; }
      const parents = git(t.path, ['rev-list', '--parents', '-n', '1', t.head], i.source.gitTimeoutMs, true);
      const prHeads = i.source.openHeads!;
      if (!parents.ok || parents.out.trim().split(/\s+/u).some(ref => prHeads.has(ref))
        || (t.branch && prHeads.has(t.branch.replace(/^refs\/heads\//u, '')))) {
        kept['open PR or ancestry unknown'] = (kept['open PR or ancestry unknown'] ?? 0) + 1; continue;
      }
    }
    const st = git(t.path, ['status', '--porcelain'], source?.gitTimeoutMs ?? 20_000, true);
    const merged = i.source ? true : t.head ? isMergedWorktree(i.repoGit, t.head, i.originMain, i.mergedHeads) : null;
    const v = judgeWorktree({ ...t, inUse: false, dirty: st.ok ? st.out.trim() !== '' : null, merged }, i.nowMs, policy);
    if (!v.reclaim) { kept[v.why] = (kept[v.why] ?? 0) + 1; continue; }
    if (!i.source) {
      const ig = git(t.path, ['status', '--porcelain', '-z', '--ignored'], 20_000, true);
      const work = ig.ok ? ignoredWork(t.path, ig.out) : null;
      if (work === null || work.length) { kept['ignored files to look at'] = (kept['ignored files to look at'] ?? 0) + 1; continue; }
      // read again just before the removal: a process can enter a tree while the trees before it are judged
      const cur = readCwds();
      const now = judgeWorktree({ ...t, inUse: cur === null ? null : cwdInside(cur.map(canonicalPath), t.path), dirty: false, merged: true }, i.nowMs, policy);
      if (!now.reclaim) { kept[now.why] = (kept[now.why] ?? 0) + 1; continue; }
    }
    const listed = !i.list || i.list.named(t.path);
    if (!i.apply) { removed.push(`(dry) ${t.path}`); continue; }
    if (!listed) { kept['not listed before'] = (kept['not listed before'] ?? 0) + 1; continue; }
    if (i.source) {
      const bundle = salvageHead(t.path, t.head!, join(i.stateRoot, i.source.salvageDir), i.source.gitTimeoutMs);
      if (!bundle) { kept['bundle failed'] = (kept['bundle failed'] ?? 0) + 1; continue; }
      salvaged.push(bundle);
      const head = git(t.path, ['rev-parse', 'HEAD'], i.source.gitTimeoutMs, true);
      const branch = git(t.path, ['symbolic-ref', '-q', 'HEAD'], i.source.gitTimeoutMs, true);
      const latestCwds = readCwds();
      if (!head.ok || head.out.trim() !== t.head || (branch.out.trim() || null) !== t.branch
        || touched(t.path) !== t.mtimeMs || latestCwds === null || cwdInside(latestCwds.map(canonicalPath), t.path)) {
        kept['changed during salvage'] = (kept['changed during salvage'] ?? 0) + 1; continue;
      }
    }
    const ok = i.removeWorktree ? i.removeWorktree(i.repoGit, t.path) : git(i.repoGit, ['worktree', 'remove', t.path], source?.gitTimeoutMs ?? 60_000).ok;   // never --force: git refuses a dirty tree on its own
    if (ok) removed.push(t.path); else kept['remove refused'] = (kept['remove refused'] ?? 0) + 1;
  }
  const run: ReclaimRun = { at: new Date(i.nowMs).toISOString(), total: trees.length, judged, removed, kept, apply: i.apply, ...(i.source ? { repoGit: i.repoGit, salvaged } : {}) };
  try { mkdirSync(dirname(worktreeReclaimLedger(i.stateRoot)), { recursive: true }); appendFileSync(worktreeReclaimLedger(i.stateRoot), `${JSON.stringify(run)}\n`); } catch { /* the run line is observation */ }
  return run;
}
