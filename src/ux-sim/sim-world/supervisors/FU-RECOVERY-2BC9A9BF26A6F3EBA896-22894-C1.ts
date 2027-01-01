import { deepStrictEqual, equal, ok } from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { seams } from '../../../self-implement/test-seams.js';
import type { SimWorldScenario } from '../types.js';

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'FU-RECOVERY-2BC9A9BF26A6F3EBA896-22894-C1',
  title: 'Finished child commit handling preserves and commits changes without a fatal pathspec abort',
  async run(ctx) {
    const root = mkdtempSync(join(ctx.universeRoot ?? tmpdir(), `fu-22894-c1-s${ctx.seed}-`));
    const oldPath = 'src/ux-sim/sim-world/supervisors/GUEST-COMPUTER-STAYS-AWAKE.ts';
    const newPath = 'src/ux-sim/sim-world/supervisors/guest-computer-stays-awake.ts';
    try {
      // Case 1: Staged rename (git mv) — oldPath is in HEAD and trackedChanges, absent from index and working tree.
      const repo1 = join(root, 'repo-rename');
      const wt1 = join(root, 'child-rename');
      mkdirSync(join(repo1, 'src/ux-sim/sim-world/supervisors'), { recursive: true });
      git(repo1, 'init', '-q');
      writeFileSync(join(repo1, oldPath), 'export const awake = true;\n');
      git(repo1, 'add', oldPath);
      git(repo1, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'base');
      const base1 = git(repo1, 'rev-parse', 'HEAD');
      git(repo1, 'worktree', 'add', '-qb', 'capsule/0d685006-2b0', wt1);

      const events1: Array<{ event: string; data: Record<string, unknown> }> = [];
      const renameResult = await runSelfImplement({
        feature: `Update ${oldPath} and ${newPath}`,
        completion: 'worktree-only',
        memory: false,
        writeGoalExecutionRecord: () => {},
        writeGoalRunRecord: () => {},
        seams: seams({
          changedFilesForGateRoute: () => [],
          reviewScopeDiff: async () => '',
          createWorktree: async () => ({ path: wt1, branch: 'capsule/0d685006-2b0', base: base1, resolvedBase: base1, invokedHead: base1 }),
          implement: async () => {
            git(wt1, 'mv', oldPath, newPath);
            writeFileSync(join(wt1, newPath), 'export const awake = "renamed";\n');
            return { ok: true, summary: 'renamed supervisor scene', completionDisposition: 'completed-without-changes' };
          },
          writeRunLedger: (entry) => { events1.push({ event: entry.event, data: entry.data }); },
        }),
      });
      const commitEvent1 = events1.find(({ event }) => event === 'finished-child-commit')?.data;
      equal(renameResult.ok, true, `rename expected ok=true, got stage=${renameResult.stage} detail=${renameResult.detail}`);
      equal(renameResult.implementAbortReason, undefined);
      equal(commitEvent1?.status, 'committed');
      deepStrictEqual(
        git(wt1, 'diff', '--name-only', base1, 'HEAD').split('\n').filter(Boolean).sort(),
        [oldPath, newPath].sort(),
      );
      ok(git(wt1, 'show', `HEAD:${newPath}`).includes('renamed'));

      // Case 2: Unmatched/missing path reported alongside a real edit does not abort with fatal pathspec.
      const repo2 = join(root, 'repo-missing');
      const wt2 = join(root, 'child-missing');
      mkdirSync(join(repo2, 'src/ux-sim/sim-world/supervisors'), { recursive: true });
      git(repo2, 'init', '-q');
      writeFileSync(join(repo2, newPath), 'export const awake = true;\n');
      git(repo2, 'add', newPath);
      git(repo2, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'base');
      const base2 = git(repo2, 'rev-parse', 'HEAD');
      git(repo2, 'worktree', 'add', '-qb', 'capsule/missing-path', wt2);

      const events2: Array<{ event: string; data: Record<string, unknown> }> = [];
      const missingResult = await runSelfImplement({
        feature: `Update ${oldPath} and ${newPath}`,
        completion: 'worktree-only',
        memory: false,
        writeGoalExecutionRecord: () => {},
        writeGoalRunRecord: () => {},
        seams: seams({
          changedFilesForGateRoute: () => [],
          reviewScopeDiff: async () => '',
          createWorktree: async () => ({ path: wt2, branch: 'capsule/missing-path', base: base2, resolvedBase: base2, invokedHead: base2 }),
          implement: async () => {
            writeFileSync(join(wt2, newPath), 'export const awake = "updated";\n');
            return { ok: true, summary: 'updated file', completionDisposition: 'completed-without-changes' };
          },
          detectUncommittedWork: () => ({ status: 'changes', trackedChanges: [oldPath, newPath], untrackedFiles: [] }),
          writeRunLedger: (entry) => { events2.push({ event: entry.event, data: entry.data }); },
        }),
      });
      const commitEvent2 = events2.find(({ event }) => event === 'finished-child-commit')?.data;
      equal(missingResult.ok, true, `missing expected ok=true, got stage=${missingResult.stage} detail=${missingResult.detail}`);
      equal(missingResult.implementAbortReason, undefined);
      equal(commitEvent2?.status, 'committed');
      deepStrictEqual(git(wt2, 'diff', '--name-only', base2, 'HEAD').split('\n').filter(Boolean), [newPath]);

      ctx.recorder.event('fu-recovery.finished-child-commit', {
        renameStatus: commitEvent1?.status ?? null,
        missingPathStatus: commitEvent2?.status ?? null,
      });
      return { ok: true };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
}];
