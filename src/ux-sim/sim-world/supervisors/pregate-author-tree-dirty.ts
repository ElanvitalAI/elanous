// PREGATE-AUTHOR-TREE-DIRTY: a dirty worktree other than the caller never blocks the PR head gate.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPregateMainFrom, type PregateRun } from '../self-implement/pregate-author-tree-caller-only-live-pregate.js';
import type { SimWorldScenario } from '../types.js';

export interface PregateAuthorTreeDirtyResult {
  /** Caller is a detached worktree; the worktree holding the PR branch is dirty (the reported symptom). */
  readonly detachedCallerDirtyPrTree: PregateRun;
  /** Caller holds the PR branch and is clean; a sibling on the same branch is dirty. */
  readonly cleanPrCallerDirtySibling: PregateRun;
  /** Caller holds the PR branch and is itself dirty — the refusal that must stay. */
  readonly dirtyPrCaller: PregateRun;
  readonly prCallerPaths: readonly string[];
}

export function runPregateAuthorTreeDirtyFixtures(): PregateAuthorTreeDirtyResult {
  const root = mkdtempSync(join(tmpdir(), 'pregate-author-tree-dirty-'));
  const prTree = join(root, 'pr-tree');
  const sibling = join(root, 'sibling');
  const detached = join(root, 'detached');
  const inflight = join(root, 'inflight');
  const git = (...args: string[]) => {
    const run = spawnSync('git', args, { encoding: 'utf8', timeout: 15_000 });
    if (run.status !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr}`);
  };
  try {
    git('init', '-q', '-b', 'pr', prTree);
    git('-C', prTree, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--allow-empty', '-qm', 'initial');
    git('-C', prTree, 'worktree', 'add', '--force', '-q', sibling, 'pr');
    git('-C', prTree, 'worktree', 'add', '-q', '--detach', detached, 'pr');
    writeFileSync(join(prTree, 'unfinished'), 'dirty PR worktree');
    const detachedCallerDirtyPrTree = runPregateMainFrom(detached, inflight);
    rmSync(join(prTree, 'unfinished'));
    writeFileSync(join(sibling, 'unfinished'), 'dirty sibling');
    const cleanPrCallerDirtySibling = runPregateMainFrom(prTree, inflight);
    writeFileSync(join(prTree, 'unfinished'), 'dirty caller');
    const dirtyPrCaller = runPregateMainFrom(prTree, inflight);
    return { detachedCallerDirtyPrTree, cleanPrCallerDirtySibling, dirtyPrCaller, prCallerPaths: [prTree, realpathSync(prTree)] };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const reachedGate = (run: PregateRun) => run.status === 0 && run.stdout.includes('PREGATE_CALLER_GUARD_PASSED');

export function judgePregateAuthorTreeDirty(r: PregateAuthorTreeDirtyResult): { readonly c1: boolean; readonly e1: boolean } {
  const c1 = reachedGate(r.detachedCallerDirtyPrTree) && reachedGate(r.cleanPrCallerDirtySibling);
  const e1 = r.dirtyPrCaller.status === 2
    && r.prCallerPaths.some((path) => r.dirtyPrCaller.stderr.includes(`PREGATE_REFUSED AUTHOR_TREE_DIRTY ${path}`));
  return { c1, e1 };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-AUTHOR-TREE-DIRTY',
  title: 'Pregate gates the PR head commit regardless of other worktrees\' dirty state',
  async run(ctx) {
    const result = runPregateAuthorTreeDirtyFixtures();
    const { c1, e1 } = judgePregateAuthorTreeDirty(result);
    ctx.recorder.event('supervisors:pregate-author-tree-dirty', {
      c1, e1,
      detachedStatus: result.detachedCallerDirtyPrTree.status,
      siblingStatus: result.cleanPrCallerDirtySibling.status,
      dirtyCallerStatus: result.dirtyPrCaller.status,
    });
    if (c1 && e1) return { ok: true };
    return {
      ok: false,
      reason: !c1 ? 'C1: another dirty worktree blocked the PR head gate' : 'E1: dirty PR caller was not refused',
      diff: [result.detachedCallerDirtyPrTree, result.cleanPrCallerDirtySibling, result.dirtyPrCaller]
        .map((run) => `rc=${run.status} ${run.stdout.slice(-160)} ${run.stderr.slice(-240)}`).join('\n'),
    };
  },
}];
