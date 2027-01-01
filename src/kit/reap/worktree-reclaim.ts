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
import { lsofBin } from './lsof.js';
import { foldersInUse, personalPath, plainPath, seenPath } from './seen-path.js';
import { markFolderCommitOutcome, recordFolderCommitBeforeRemove, removedFoldersLedgerPath } from './removed-commit-ledger.js';

export interface WorktreeFact {
  readonly path: string; readonly head: string | null; readonly branch: string | null; readonly locked: boolean;
  readonly mtimeMs: number | null; readonly dirty: boolean | null; readonly merged: boolean | null; readonly inUse: boolean | null;
}
export interface WorktreeReclaimPolicy { readonly minAgeH: number; readonly maxPerRun: number; readonly keepPrefixes: readonly string[]; readonly countMax: number;
  /** With apply and a `load1` reader: no removal while the one-minute load is at or above this. Absent = no limit. */ readonly load1Max?: number;
  /** One pass stops after this long; the next one goes on with the tree it stopped at. Absent = no limit. */ readonly maxRunSec?: number }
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
  const ps = spawnSync('ps', ['-axww', '-o', 'pid=', '-o', 'command='], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (ps.status !== 0 || !ps.stdout) return null;
  const r = spawnSync(lsofBin(), ['-nP', '-Fn'], { encoding: 'utf8', timeout: 30_000, maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 || r.error) return null;
  const otherCommands = ps.stdout.split('\n').filter(line => Number(/^\s*(\d+)\s/u.exec(line)?.[1]) !== process.pid).join('\n');
  return [...String(r.stdout ?? '').split('\n').filter(l => l.startsWith('n/')).map(l => l.slice(1)), ...commandPaths(otherCommands).map(p => seenPath(p))]; // lsof names real places already; a command line may name a link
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
export interface ReclaimRun { readonly repoGit?: string; readonly salvaged?: readonly WorktreeSalvage[]; readonly at: string; readonly total: number; readonly judged: number; readonly removed: readonly string[]; readonly kept: Readonly<Record<string, number>>; readonly apply: boolean;
  /** The tree the next pass begins with: this one stopped before it. */ readonly next?: string }
// WORKTREE-RECLAIM-NEVER-REMOVED: git calls a tree with ignored files clean and `worktree remove` deletes them without a word. Only what a
// build or a debug run writes again may go that way; anything else keeps the tree until someone looks.
const REGENERABLE = new Set(['node_modules', 'dist', '.next', '__pycache__', '.elanous-test']);
export const regenerableIgnored = (rel: string): boolean => rel.split('/').some(part => REGENERABLE.has(part)) || /\.tsbuildinfo$/u.test(rel);
/** The logs our own programs write beside a checkout, by their place and their names (debug/log.ts, mss/logging/retention.ts). A log that somebody
 *  wrote as a result has another name or lies elsewhere: it is work, whatever it ends in. */
const OWN_LOG = /^(?:log|\.elanous\/debug)\/(?:debug|chat|retention)-\d+(?:\.\d+)*\.log$/u;
export const isOwnDebugLog = (rel: string): boolean => OWN_LOG.test(rel);
/** Ignored files that are neither regenerable nor a debug log of ours (first few) · null = unreadable (the tree is kept). */
export function ignoredWork(tree: string, statusIgnored: string): string[] | null {
  const found: string[] = [];
  const walk = (rel: string): void => {
    if (found.length >= 3 || REGENERABLE.has(basename(rel))) return;
    const st = lstatSync(join(tree, rel));
    if (st.isSymbolicLink()) return; // a link holds nothing of its own (`log/latest`)
    if (st.isDirectory()) { for (const n of readdirSync(join(tree, rel))) walk(join(rel, n)); return; }
    if (!regenerableIgnored(rel) && !OWN_LOG.test(rel)) found.push(rel);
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
  /** The one-minute load now. The guardian's command gives it; without it nothing waits. */
  readonly load1?: () => number;
  /** The running clock of one pass (tests pass their own). */
  readonly clock?: () => number;
  /** Producer allowlist and verified open PR heads for the off-HQ pass. Null protection fails closed. */
  readonly source?: {
    readonly home: string;
    readonly salvageDir: string;
    readonly gitTimeoutMs: number;
    readonly pathPatterns: readonly string[];
    readonly openHeads: ReadonlySet<string> | null;
    /** HQ said it holds this commit. Given: a checkout goes only when HQ holds its commit, and when no ignored file needs a look. */
    readonly heldAtHq?: (commit: string) => boolean;
    /** the commits it does not hold yet, for HQ to be asked about */
    readonly onLacks?: (commit: string) => void;
  };
  /** Optional merged PR head SHAs (`PR head ⊂ merged`) in addition to `origin/main` ancestry/content. */
  readonly mergedHeads?: ReadonlySet<string>;
  /** Explicit listing-only proof that HEAD is on a GitHub branch or PR; never used for apply. */
  readonly githubList?: boolean;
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
  if (i.githubList && (i.apply || i.source)) throw new Error('GitHub worktree proof is listing only');
  const release = reclaimLock(i.repoGit);
  try { return reclaimWorktreesLocked(i); } finally { release(); }
}

function reclaimWorktreesLocked(i: ReclaimWorktreesInput): ReclaimRun {
  const trees = listWorktrees(i.repoGit);
  // RECLAIM-WAITS-FOR-CALM: judging and removing 30,000 files a tree is work the machine can do later. Read at the start and before each tree.
  const tooBusy = (): boolean => i.apply && i.policy.load1Max !== undefined && i.load1 !== undefined && i.load1() >= i.policy.load1Max;
  const busyKept = `load ${i.policy.load1Max} or more`;
  const goesOnAt = i.apply && !i.source ? lastRun(i.stateRoot)?.next : undefined;
  if (tooBusy()) return recordRun(i, { at: new Date(i.nowMs).toISOString(), total: trees.length, judged: 0, removed: [], kept: { [busyKept]: trees.length }, apply: true, ...(goesOnAt ? { next: goesOnAt } : {}), ...(i.source ? { repoGit: i.repoGit, salvaged: [] } : {}) });
  const source = i.source;
  const home = source ? canonicalPath(source.home) : '';
  const producerPatterns = source?.pathPatterns.map(pattern => new Bun.Glob(pattern)) ?? [];
  const repoRoot = source ? canonicalPath(basename(i.repoGit) === '.git' ? dirname(i.repoGit) : i.repoGit) : '';
  // A tree in a personal folder, also by a link to it, is never entered: not judged, not removed, only counted.
  const own = new Set(trees.filter(t => personalPath(seenPath(t.path))).map(t => t.path));
  const personal = trees.filter(t => own.has(t.path)
    && (!source || producerPatterns.some(pattern => pattern.match(relative(resolve(source.home), resolve(t.path)))))).length;
  const registered = trees.filter(t => !own.has(t.path)).filter(t => {
    if (!source) return true;
    const path = canonicalPath(t.path);
    const name = relative(home, path);
    const registeredName = relative(resolve(source.home), resolve(t.path));
    return path !== repoRoot && name === registeredName && !name.startsWith('../')
      && producerPatterns.some(pattern => pattern.match(name));
  });
  const readCwds = i.cwds ?? (() => processCwds(Boolean(source)));
  // RECLAIM-OPENS-NO-PHOTOS: every path here is another process's own file. They are compared by their letters and never opened.
  const inUse = (seen: readonly string[] | null, t: { readonly path: string; readonly named: string }): boolean | null => {
    if (seen === null) return null;
    return foldersInUse([t.path, t.named], seen).size > 0;
  };
  const cwds = readCwds();
  const usedNow = cwds === null ? null : foldersInUse(registered.flatMap(t => [t.path, canonicalPath(t.path)]), cwds);
  const keepPrefixes = i.policy.keepPrefixes.map(canonicalPath);
  const policy: WorktreeReclaimPolicy = { ...i.policy, keepPrefixes, minAgeH: i.githubList ? Math.max(6, i.policy.minAgeH) : i.policy.minAgeH };
  const github = i.githubList ? require('../hand-workspace/job-worktree.js') as typeof import('../hand-workspace/job-worktree.js') : null;
  const tips = github ? github.githubTips(i.repoGit) : null;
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
  const withTime = registered.map(t => ({ ...t, named: t.path, path: canonicalPath(t.path), mtimeMs: touched(t.path) }))
    .filter(t => t.mtimeMs !== null).sort((a, b) => a.mtimeMs! - b.mtimeMs!);
  // A pass that stopped early goes on where it stopped: at HQ 251 old trees that may never go stand first, and a pass from the top spends its whole
  // time on them (12-24: 294 judged in 539 s of a 600 s limit, 20 removed).
  const from = goesOnAt ? withTime.findIndex(t => t.path === goesOnAt) : -1;
  if (from > 0) withTime.push(...withTime.splice(0, from));
  const clock = i.clock ?? Date.now, startedMs = clock();
  let next: string | undefined;
  const salvaged: WorktreeSalvage[] = [];
  const removed: string[] = []; const kept: Record<string, number> = {}; let judged = 0;
  if (personal) kept['in a personal folder'] = personal; // never entered, so never judged
  for (const t of withTime) {
    if (removed.length >= policy.maxPerRun) { next = t.path; break; }
    if (i.apply && policy.maxRunSec !== undefined && clock() - startedMs >= policy.maxRunSec * 1000) { kept['no time left in this pass'] = withTime.length - judged; next = t.path; break; }
    judged++;
    if (mainRoot && t.path === mainRoot) { kept['main checkout'] = (kept['main checkout'] ?? 0) + 1; continue; }
    // cheap checks first — git is asked only for a tree that is old, unlocked and idle
    const pre = judgeWorktree({ ...t, inUse: usedNow === null ? null : usedNow.has(plainPath(t.path)) || usedNow.has(plainPath(t.named)), dirty: false, merged: true }, i.nowMs, policy);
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
    let merged = i.source ? true : t.head ? isMergedWorktree(i.repoGit, t.head, i.originMain, i.mergedHeads) : null;
    if (i.githubList && merged !== true && t.head) {
      merged = github!.githubContains(t.path, t.head, tips);
    }
    if (i.githubList && github!.hiddenIndex(t.path) !== false) { kept['hidden index or unknown'] = (kept['hidden index or unknown'] ?? 0) + 1; continue; }
    const v = judgeWorktree({ ...t, inUse: false, dirty: st.ok ? st.out.trim() !== '' : null, merged }, i.nowMs, policy);
    if (!v.reclaim) { kept[v.why] = (kept[v.why] ?? 0) + 1; continue; }
    if (!i.source) {
      const ig = git(t.path, ['status', '--porcelain', '-z', '--ignored'], 20_000, true);
      const work = ig.ok ? ignoredWork(t.path, ig.out) : null;
      if (work === null || work.length) { kept['ignored files to look at'] = (kept['ignored files to look at'] ?? 0) + 1; continue; }
      // read again just before the removal: a process can enter a tree while the trees before it are judged
      const now = judgeWorktree({ ...t, inUse: inUse(readCwds(), t), dirty: false, merged: true }, i.nowMs, policy);
      if (!now.reclaim) { kept[now.why] = (kept[now.why] ?? 0) + 1; continue; }
    }
    let atHq = true;
    if (i.source?.heldAtHq) {
      const ig = git(t.path, ['status', '--porcelain', '-z', '--ignored'], i.source.gitTimeoutMs, true);
      const work = ig.ok ? ignoredWork(t.path, ig.out) : null;
      if (work === null || work.length) { kept['ignored files to look at'] = (kept['ignored files to look at'] ?? 0) + 1; continue; }
      atHq = i.source.heldAtHq(t.head!);
      if (!atHq) i.source.onLacks?.(t.head!);
    }
    const listed = !i.list || i.list.named(t.path);
    if (!atHq) { kept['HQ does not hold it yet'] = (kept['HQ does not hold it yet'] ?? 0) + 1; continue; }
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
        || touched(t.path) !== t.mtimeMs || inUse(latestCwds, t) !== false) {
        kept['changed during salvage'] = (kept['changed during salvage'] ?? 0) + 1; continue;
      }
    }
    if (tooBusy()) { kept[busyKept] = withTime.length - judged + 1; next = t.path; break; }
    const commit = t.head ?? '';
    const where = i.source
      ? `bundle:${salvaged[salvaged.length - 1] ?? i.source.salvageDir}`
      : (i.githubList && !isMergedWorktree(i.repoGit, commit, i.originMain, i.mergedHeads) ? 'origin:github' : `origin:${i.originMain}`);
    const ledgerPath = removedFoldersLedgerPath(i.stateRoot);
    const recorded = recordFolderCommitBeforeRemove(ledgerPath, {
      folder: t.path, commit, where, by: 'worktree-reclaim', at: new Date(i.nowMs).toISOString(),
    });
    if (!recorded.ok) { kept[recorded.why] = (kept[recorded.why] ?? 0) + 1; continue; }
    if (!i.removeWorktree) {
      const headNow = git(t.path, ['rev-parse', '--verify', 'HEAD'], source?.gitTimeoutMs ?? 20_000, true);
      if (!headNow.ok || headNow.out.trim() !== commit) {
        markFolderCommitOutcome(ledgerPath, { folder: t.path, commit, ok: false, error: 'head-changed' });
        kept['head-changed'] = (kept['head-changed'] ?? 0) + 1;
        continue;
      }
    }
    const ok = i.removeWorktree ? i.removeWorktree(i.repoGit, t.path) : git(i.repoGit, ['worktree', 'remove', t.path], source?.gitTimeoutMs ?? 60_000).ok;   // never --force: git refuses a dirty tree on its own
    markFolderCommitOutcome(ledgerPath, { folder: t.path, commit, ok, ...(ok ? {} : { error: 'remove-failed' }) });
    if (ok) removed.push(t.path); else kept['remove refused'] = (kept['remove refused'] ?? 0) + 1;
  }
  const run: ReclaimRun = { at: new Date(i.nowMs).toISOString(), total: trees.length, judged, removed, kept, apply: i.apply, ...(next && !i.source ? { next } : {}), ...(i.source ? { repoGit: i.repoGit, salvaged } : {}) };
  return recordRun(i, run);
}

/** The newest applied row of the ledger, or null. */
function lastRun(stateRoot: string): ReclaimRun | null {
  try { return readFileSync(worktreeReclaimLedger(stateRoot), 'utf8').trim().split('\n').reverse().map(l => JSON.parse(l) as ReclaimRun).find(r => r.apply && !r.repoGit) ?? null; } catch { return null; }
}

function recordRun(i: ReclaimWorktreesInput, run: ReclaimRun): ReclaimRun {
  if (i.source && !i.apply) return run; // PREVIEW-WRITES-NOTHING: `gc --worktrees` without --apply leaves no line (the guardian's own trial tick does)
  try { mkdirSync(dirname(worktreeReclaimLedger(i.stateRoot)), { recursive: true }); appendFileSync(worktreeReclaimLedger(i.stateRoot), `${JSON.stringify(run)}\n`); } catch { /* the run line is observation */ }
  return run;
}
