// kit/pin-liveness/git — PIN-LIVENESS-ONE (대표 11-29 22:4x «이 안에 워크트리도 · git refs 도»): the dispose ports of the git
// debris kinds (worktree · branch · ref), real git, behind the executor (dispose.ts) — so the fence, the evidence re-read,
// archive-first and the approval boundary are the same as every other kind.
//
// Safety contract (each line has a falsification test in git-sim.test.ts):
//   · nothing is deleted before its unique work sits under refs/pin-archive/… (a failed archive keeps the original)
//   · a ref is archived and deleted by compare-and-swap on the oid the plan saw (a moved ref is never deleted)
//   · a branch checked out in any worktree is never deleted
//   · a worktree is snapshotted WITHOUT touching it (temporary index → commit-tree · dirty and untracked files included) and
//     removed only when its dev/ino is the one measured and the snapshot ref still holds the snapshot
//   · every destructive step is behind the approval boundary (the executor) — this file never decides «approved»
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DisposePort, ExecPlan } from './dispose.js';
import { planRef, planWorktree, refSpec, worktreeSpec, type PinVerdict, type RefFacts, type WorktreeFacts } from './index.js';

export const ARCHIVE_NS = 'refs/pin-archive';
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const SAFE_REF = /^refs\/[A-Za-z0-9._/@-]+$/;

export interface GitResult { readonly ok: boolean; readonly out: string; readonly err: string }
export type GitRunner = (args: readonly string[], opts?: { cwd?: string; input?: string; env?: Record<string, string> }) => GitResult;
export const realGit = (gitDir: string): GitRunner => (args, opts = {}) => {
  const r = spawnSync('git', opts.cwd ? ['-C', opts.cwd, ...args] : [`--git-dir=${gitDir}`, ...args], { encoding: 'utf8', input: opts.input, env: { ...process.env, ...(opts.env ?? {}) } });
  return { ok: r.status === 0, out: String(r.stdout ?? '').trim(), err: String(r.stderr ?? r.error?.message ?? '').trim() };
};
const must = (r: GitResult, what: string): string => { if (!r.ok) throw new Error(`${what}: ${r.err.split('\n')[0] || 'failed'}`); return r.out; };

/** refs/heads/x → refs/pin-archive/heads/x (the same tail · one namespace). */
export const archiveRefOf = (ref: string): string => `${ARCHIVE_NS}/${ref.replace(/^refs\//, '')}`;

/** Make `archive` point at `oid` — create, or accept an archive that already holds that oid (a restart). Never overwrites a
 *  different archive: that one gets an `@<oid8>` suffix. Returns the archive ref used. */
function writeArchive(git: GitRunner, archive: string, oid: string, verifySource?: { ref: string; oid: string }): string {
  if (!SAFE_REF.test(archive) || !OID.test(oid)) throw new Error(`invalid archive ${archive} ${oid}`);
  const have = git(['rev-parse', '--verify', '--quiet', `${archive}^{commit}`]);
  if (have.ok && have.out === oid) return archive;
  const target = have.ok ? `${archive}@${oid.slice(0, 8)}` : archive;
  const again = git(['rev-parse', '--verify', '--quiet', `${target}^{commit}`]);
  if (again.ok && again.out === oid) return target;
  const verify = verifySource ? `verify ${verifySource.ref} ${verifySource.oid}\n` : '';
  must(git(['update-ref', '--stdin'], { input: `start\n${verify}create ${target} ${oid}\nprepare\ncommit\n` }), `archive ${target}`);
  return target;
}

// ── branch · ref ────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GitRefFacts extends RefFacts {
  /** the full ref name (refs/heads/… · refs/train-manager/pr/…) */
  readonly full: string;
  /** the oid the facts were read at — every write is compare-and-swap on it */
  readonly oid: string;
}
export type RefExecPlan = ExecPlan & { readonly action: 'delete' | 'archive-ref' | 'keep' };

/** What the caller knows about PRs (gh / the mirror) — the git side is read here. */
export interface PrFacts { readonly openPrUpdatedMs: number | null; readonly prClosed: boolean }

/** Read one ref's facts from git (oid · own commits vs main · last commit · landed). Throws when git cannot answer. */
export function readRefFacts(git: GitRunner, full: string, main: string, pr: PrFacts): GitRefFacts {
  if (!SAFE_REF.test(full)) throw new Error(`invalid ref ${full}`);
  const oid = must(git(['rev-parse', '--verify', `${full}^{commit}`]), `rev-parse ${full}`);
  const own = Number(must(git(['rev-list', '--count', full, '--not', main]), 'rev-list'));
  const at = Number(must(git(['log', '-1', '--format=%ct', full]), 'log')) * 1000;
  const isBranch = full.startsWith('refs/heads/');
  return { ref: full.replace(/^refs\/(heads\/)?/, ''), full, oid, kind: isBranch ? 'branch' : 'ref', ownCommits: Number.isSafeInteger(own) ? own : -1,
    lastCommitMs: Number.isFinite(at) ? at : null, landed: own === 0 && git(['merge-base', '--is-ancestor', full, main]).ok, ...pr };
}

/** Branches checked out in any worktree of this repository (never deleted). */
export function checkedOutBranches(git: GitRunner): Set<string> {
  const out = must(git(['worktree', 'list', '--porcelain']), 'worktree list');
  return new Set(out.split('\n').filter((l) => l.startsWith('branch ')).map((l) => l.slice('branch '.length)));
}

export function refPort(git: GitRunner, main: string, prOf: (full: string) => PrFacts): DisposePort<GitRefFacts, RefExecPlan> {
  return {
    spec: refSpec as unknown as DisposePort<GitRefFacts, RefExecPlan>['spec'],
    disposeEnded: true, // a landed / PR-closed ref with 0 own commits is still a ref: its end ritual is the delete
    recheck: (r) => readRefFacts(git, r.full, main, prOf(r.full)),
    plan: (r, v: PinVerdict) => {
      const p = planRef(r, v);
      // WORKTREE-REF-DELETE-GUARD (12-15): case-folded — on APFS/NTFS `refs/heads/op/x` and a checked-out `OP/x` are one loose file.
      const out = new Set([...checkedOutBranches(git)].map((b) => b.toLowerCase())).has(r.full.toLowerCase());
      if (out) return { ...p, action: 'keep', keep: true, destructive: false, why: 'checked out in a worktree' };
      return { ...p, keep: p.action === 'keep', destructive: p.action !== 'keep', archive: p.action === 'archive-ref' };
    },
    archive: (r) => writeArchive(git, archiveRefOf(r.full), r.oid, { ref: r.full, oid: r.oid }),
    dispose: (r, p, archived) => {
      if (p.action === 'archive-ref') {
        if (!archived) throw new Error('no archive — refused');
        const held = must(git(['rev-parse', '--verify', `${archived}^{commit}`]), 'archive readback');
        if (held !== r.oid) throw new Error(`archive ${archived} holds ${held.slice(0, 8)} ≠ ${r.oid.slice(0, 8)} — refused`);
      }
      // compare-and-swap: deleted only if it still points where the facts were read
      must(git(['update-ref', '--stdin'], { input: `start\ndelete ${r.full} ${r.oid}\nprepare\ncommit\n` }), `delete ${r.full}`);
      return { deleted: r.full, archived };
    },
  };
}

// ── worktree ────────────────────────────────────────────────────────────────────────────────────────────────────────

export interface GitWorktreeFacts extends WorktreeFacts {
  readonly head: string;
  /** dev:ino of the folder when measured — the removal refuses a different folder at the same path */
  readonly identity: string;
}
export type WorktreeExecPlan = ExecPlan & { readonly action: 'return-ritual' };

const identityOf = (path: string): string => { const s = lstatSync(path, { bigint: true }); if (!s.isDirectory()) throw new Error(`${path} is not a directory`); return `${s.dev}:${s.ino}`; };

/** Owner/PR liveness comes from the caller (tabs · gh); the tree's own facts are read here. */
export interface WorktreeOwnerFacts { readonly owner: string | null; readonly ownerTabAtMs: number | null; readonly openPrUpdatedMs: number | null; readonly released: boolean }

export function readWorktreeFacts(git: GitRunner, path: string, owner: WorktreeOwnerFacts): GitWorktreeFacts {
  const identity = identityOf(path);
  const head = must(git(['rev-parse', 'HEAD'], { cwd: path }), 'rev-parse HEAD');
  const branch = git(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: path });
  const status = must(git(['status', '--porcelain', '--untracked-files=all'], { cwd: path }), 'status');
  const ahead = Number(must(git(['rev-list', '--count', 'HEAD', '--not', '--remotes'], { cwd: path }), 'rev-list'));
  const commitAt = Number(must(git(['log', '-1', '--format=%ct'], { cwd: path }), 'log')) * 1000;
  // last change = the newest of the tree's index (staging · checkout) and every changed / untracked file
  const admin = must(git(['rev-parse', '--absolute-git-dir'], { cwd: path }), 'git-dir');
  const changed = status.split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^.* -> /, '').replace(/^"|"$/g, ''));
  const mt = (f: string): number => { try { return lstatSync(f).mtimeMs; } catch { return 0; } };
  const changeAt = Math.max(mt(join(admin, 'index')), ...changed.map((f) => mt(join(path, f))));
  return { path, branch: branch.ok ? branch.out : null, ...owner, lastCommitMs: Number.isFinite(commitAt) ? commitAt : null, lastChangeMs: changeAt > 0 ? changeAt : null,
    dirty: status.length > 0, unpushed: Number.isSafeInteger(ahead) ? ahead : 1, head, identity };
}

/** A commit holding the tree exactly as it is (tracked edits ⊕ untracked files · ignored files excluded) — made with a
 *  temporary index, so the tree, its index and its HEAD are not touched. */
export function snapshotWorktree(git: GitRunner, path: string, message: string): string {
  const tmp = mkdtempSync(join(tmpdir(), 'pin-snap-'));
  try {
    // dated at HEAD's commit time: the same tree → the same snapshot oid, so a restart finds the archive it already wrote
    const at = `${must(git(['log', '-1', '--format=%ct', 'HEAD'], { cwd: path }), 'log')} +0000`;
    const env = { GIT_INDEX_FILE: join(tmp, 'index'), GIT_AUTHOR_NAME: 'elanous pin-liveness', GIT_AUTHOR_EMAIL: 'pin-liveness@elanous.invalid', GIT_COMMITTER_NAME: 'elanous pin-liveness', GIT_COMMITTER_EMAIL: 'pin-liveness@elanous.invalid', GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at };
    must(git(['read-tree', 'HEAD'], { cwd: path, env }), 'read-tree');
    must(git(['add', '-A'], { cwd: path, env }), 'add');
    const tree = must(git(['write-tree'], { cwd: path, env }), 'write-tree');
    return must(git(['commit-tree', tree, '-p', 'HEAD', '-m', message], { cwd: path, env }), 'commit-tree');
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

export function worktreePort(git: GitRunner, ownerOf: (path: string) => WorktreeOwnerFacts): DisposePort<GitWorktreeFacts, WorktreeExecPlan> {
  const slug = (p: string): string => p.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+/, '').slice(-120);
  return {
    spec: worktreeSpec as unknown as DisposePort<GitWorktreeFacts, WorktreeExecPlan>['spec'],
    recheck: (w) => {
      const now = readWorktreeFacts(git, w.path, ownerOf(w.path));
      if (now.identity !== w.identity) throw new Error('worktree identity changed since the sweep');
      return now;
    },
    plan: (w, v) => ({ ...planWorktree(w, v), destructive: true, archive: true }),
    archive: (w) => {
      const snap = w.dirty ? snapshotWorktree(git, w.path, `pin-liveness: kept (${w.branch ?? 'detached'})`) : w.head;
      return writeArchive(git, `${ARCHIVE_NS}/worktree/${slug(w.path)}`, snap);
    },
    dispose: (w, _p, archived) => {
      if (!archived) throw new Error('no archive — refused');
      if (identityOf(w.path) !== w.identity) throw new Error('worktree identity changed — refused');
      // the tree must still be what was archived: same HEAD, and (dirty) the same content as the snapshot
      const head = must(git(['rev-parse', 'HEAD'], { cwd: w.path }), 'rev-parse');
      if (head !== w.head) throw new Error('HEAD moved since the archive — refused');
      if (w.dirty) {
        const snapTree = must(git(['rev-parse', `${archived}^{tree}`]), 'archive tree');
        const nowSnap = snapshotWorktree(git, w.path, 'pin-liveness: kept (recheck)');
        if (must(git(['rev-parse', `${nowSnap}^{tree}`], { cwd: w.path }), 'recheck tree') !== snapTree) throw new Error('tree changed since the archive — refused');
      }
      must(git(['worktree', 'remove', '--force', w.path]), 'worktree remove');
      return { removed: w.path, archived };
    },
  };
}
