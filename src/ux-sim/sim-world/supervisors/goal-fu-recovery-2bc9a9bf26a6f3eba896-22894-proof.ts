// GOAL-FU-RECOVERY-2BC9A9BF26A6F3EBA896-22894-PROOF — real child commit after a staged rename
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runSelfImplement } from '../../../self-implement/orchestrator.js';
import { createWorktree } from '../../../git-fs/worktree.js';
import { seams } from '../../../self-implement/test-seams.js';
import { reviewScopeDiff } from '../../../self-implement/seams.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-RECOVERY-2BC9A9BF26A6F3EBA896-22894-PROOF',
  title: 'A staged rename is committed without a vanished source path',
  async run(ctx) {
    try {
      for (const fail of [false, true]) {
        const root = join(ctx.universeRoot, fail ? 'failed-commit' : 'renamed');
        mkdirSync(join(root, 'src/ux-sim/sim-world/supervisors'), { recursive: true });
        let cwd = root;
        const git = (...args: string[]) => {
          const result = spawnSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args], { cwd, encoding: 'utf8' });
          if (result.status !== 0) throw new Error(result.stderr || 'git failed');
          return result.stdout.trim();
        };
        git('init', '-q');
        const old = 'src/ux-sim/sim-world/supervisors/GUEST-COMPUTER-STAYS-AWAKE.ts';
        const next = 'src/ux-sim/sim-world/supervisors/guest-computer-stays-awake.ts';
        writeFileSync(join(root, old), 'export const value = 1;\n');
        git('add', old);
        git('commit', '-qm', 'base');
        const base = git('rev-parse', 'HEAD');
        if (fail) {
          const hook = join(root, '.git/hooks/pre-commit');
          writeFileSync(hook, '#!/bin/sh\necho fixture-commit-refused >&2\nexit 1\n');
          chmodSync(hook, 0o755);
        }
        const events: Array<{ event: string; data: Record<string, unknown> }> = [];
        const result = await runSelfImplement({
          feature: `Rename ${old} to ${next}`,
          completion: 'worktree-only', memory: false,
          writeGoalExecutionRecord: () => {}, writeGoalRunRecord: () => {},
          seams: seams({
            reviewScopeDiff,
            createWorktree: async ({ branch }) => {
              const worktree = createWorktree({ repoRoot: root, branch, base, worktreeRoot: join(ctx.universeRoot, 'worktrees') });
              cwd = worktree.path;
              return { ...worktree, resolvedBase: base, invokedHead: base };
            },
            implement: async () => { git('mv', old, next); return { ok: true, summary: 'finished' }; },
            writeRunLedger: entry => { events.push({ event: entry.event, data: entry.data }); },
          }),
        });
        const event = events.find(entry => entry.event === 'finished-child-commit');
        if (fail) {
          assert.equal(event?.data.status, 'commit-missing');
          assert.match(String(event?.data.reason), /fixture-commit-refused/);
          assert.equal(result.ok, false);
          assert.equal(result.stage, 'aborted');
          assert.equal(git('rev-parse', 'HEAD'), base);
        } else {
          assert.equal(result.ok, true);
          assert.equal(result.stage, 'worktree-completed');
          assert.equal(git('status', '--porcelain'), '');
          assert.equal(event?.data.status, 'committed');
          assert.equal(git('show', `HEAD:${next}`), 'export const value = 1;');
        }
      }
      ctx.recorder.event('rename-and-failure-verified', {});
      return { ok: true };
    } catch (error) {
      return simWorldFailure(error instanceof Error ? error.stack ?? error.message : String(error));
    }
  },
}];
