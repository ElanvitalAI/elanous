// RELEASE-COMPARE-COVERS-CUSTOMER-APPS — Pre-release comparison covers customer apps first, sums measured and unmeasured to total, and fails when apps tests are missing
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runPreReleaseCompare, type BatchExecutionResult } from '../../../release-loop/release-compare.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

const REPO_FILES = [
  'src/release-loop/rehearsal.test.ts',
  'test/rules-contract.test.ts',
  'scripts/release-build.test.ts',
  'apps/pwa/src/app/page.test.tsx',
  'apps/desktop/src/browser-pane.test.ts',
] as const;

function initFakeRepo(repoRoot: string): void {
  execFileSync('git', ['init', '-q'], { cwd: repoRoot });
  execFileSync('git', ['config', 'user.email', 'sim@elanous.local'], { cwd: repoRoot });
  execFileSync('git', ['config', 'user.name', 'Sim'], { cwd: repoRoot });
  for (const file of REPO_FILES) {
    const full = join(repoRoot, file);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, `// ${file}\n`);
  }
  execFileSync('git', ['add', '.'], { cwd: repoRoot });
  execFileSync('git', ['commit', '-qm', 'seed repo tests'], { cwd: repoRoot });
}

function passingBatch(files: readonly string[]): BatchExecutionResult {
  const suites = files.map((file) => `<testsuite name="${file}"><testcase file="${file}" name="passes"/></testsuite>`).join('');
  return {
    ended: true,
    completedFiles: [...files],
    head: {
      log: `Ran ${files.length} tests across ${files.length} files.\n${files.length} pass\n0 fail\n`,
      junit: `<testsuites>${suites}</testsuites>`,
      files,
    },
  };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'RELEASE-COMPARE-COVERS-CUSTOMER-APPS',
    title: 'Pre-release comparison covers customer apps first, sums measured and unmeasured to total, and fails when apps tests are missing',
    async run(ctx) {
      const repoRoot = join(ctx.universeRoot, 'repo');
      mkdirSync(repoRoot, { recursive: true });
      initFakeRepo(repoRoot);

      // 1. Customer apps run first and measured + unmeasured === totalFiles (5).
      const executedBatches: string[][] = [];
      const full = await runPreReleaseCompare({
        repoRoot,
        batchSize: 2,
        runBatch: (batch) => {
          executedBatches.push([...batch]);
          return passingBatch(batch);
        },
      });
      ctx.recorder.event('compare-full', {
        ok: full.ok,
        outcome: full.outcome,
        totalFiles: full.totalFiles,
        measuredCount: full.measuredCount,
        unmeasuredCount: full.unmeasuredCount,
        firstBatch: executedBatches[0],
      });
      if (
        !full.ok ||
        full.outcome !== 'pass' ||
        full.totalFiles !== 5 ||
        full.measuredCount !== 5 ||
        full.unmeasuredCount !== 0 ||
        full.measuredCount + full.unmeasuredCount !== 5 ||
        executedBatches[0]?.join(',') !== 'apps/desktop/src/browser-pane.test.ts,apps/pwa/src/app/page.test.tsx'
      ) {
        return simWorldFailure(
          'full comparison did not run customer apps first or sum to 5',
          JSON.stringify({ full, executedBatches }),
        );
      }

      // 2. Interrupted batch leaves unrun files as unmeasured and measured + unmeasured === totalFiles (5).
      const interrupted = await runPreReleaseCompare({
        repoRoot,
        batchSize: 3,
        runBatch: (batch, index) =>
          index === 0
            ? { ended: false, completedFiles: batch.slice(0, 2), reason: 'SIGTERM mid-batch' }
            : passingBatch(batch),
      });
      ctx.recorder.event('compare-interrupted', {
        ok: interrupted.ok,
        outcome: interrupted.outcome,
        measuredCount: interrupted.measuredCount,
        unmeasuredCount: interrupted.unmeasuredCount,
        unmeasuredFiles: interrupted.unmeasuredFiles,
      });
      if (
        interrupted.ok ||
        interrupted.outcome !== 'unmeasured' ||
        interrupted.totalFiles !== 5 ||
        interrupted.measuredCount !== 4 ||
        interrupted.unmeasuredCount !== 1 ||
        interrupted.measuredCount + interrupted.unmeasuredCount !== 5 ||
        interrupted.unmeasuredFiles.join(',') !== 'scripts/release-build.test.ts'
      ) {
        return simWorldFailure(
          'interrupted batch did not count unrun files as unmeasured summing to 5',
          JSON.stringify(interrupted),
        );
      }

      // 3. Missing any test under apps/ from the inventory fails the comparison.
      const missingApps = await runPreReleaseCompare({
        repoRoot,
        inventory: [
          'src/release-loop/rehearsal.test.ts',
          'test/rules-contract.test.ts',
          'scripts/release-build.test.ts',
        ],
        runBatch: () => {
          throw new Error('should not execute batches when apps/ tests are missing');
        },
      });
      ctx.recorder.event('compare-missing-apps', {
        ok: missingApps.ok,
        outcome: missingApps.outcome,
        missingAppTests: missingApps.missingAppTests,
        measuredCount: missingApps.measuredCount,
        unmeasuredCount: missingApps.unmeasuredCount,
      });
      if (
        missingApps.ok ||
        missingApps.outcome !== 'fail' ||
        missingApps.missingAppTests.join(',') !== 'apps/desktop/src/browser-pane.test.ts,apps/pwa/src/app/page.test.tsx' ||
        missingApps.measuredCount + missingApps.unmeasuredCount !== 5
      ) {
        return simWorldFailure(
          'comparison did not fail when apps/ tests were missing from inventory',
          JSON.stringify(missingApps),
        );
      }

      ctx.recorder.event('simkit.metric', { tasks: 3, completed: 3, hints: 0, calls: 3, costUsd: 0, timeMs: 1 });
      return { ok: true };
    },
  },
];
