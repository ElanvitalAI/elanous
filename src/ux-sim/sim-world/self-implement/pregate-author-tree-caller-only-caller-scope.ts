// PREGATE-AUTHOR-TREE-CALLER-ONLY-1: AUTHOR_TREE_DIRTY inspects only the invoking caller worktree, never dirty siblings.
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import type { SimWorldScenario } from '../types.js';

const testScript = resolve(import.meta.dir, '../../../../seat-state/RES/tools/test_pregate_caller_worktree.py');

/** Run the isolated caller-only AUTHOR_TREE_DIRTY guard regression suite against seat-state/RES/tools/pregate.py. */
export function runCallerWorktreeGuardCheck(cwd: string = tmpdir()): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync('python3', ['-B', testScript], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: cwd },
  });
  return { status: run.status, stdout: run.stdout ?? '', stderr: run.stderr ?? '' };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'PREGATE-AUTHOR-TREE-CALLER-ONLY-CALLER-SCOPE',
  title: 'AUTHOR_TREE_DIRTY depends on caller dirtiness rather than same-PR sibling dirtiness',
  async run(ctx) {
    const run = runCallerWorktreeGuardCheck(ctx.universeRoot);
    const passed = run.status === 0;
    ctx.recorder.event('self-implement:caller-worktree-dirty-guard', {
      status: run.status,
      passed,
      tail: `${run.stdout}${run.stderr}`.trim().slice(-300),
    });
    return passed
      ? { ok: true }
      : { ok: false, reason: 'caller-only AUTHOR_TREE_DIRTY guard test failed', diff: `${run.stdout}${run.stderr}` };
  },
}];
