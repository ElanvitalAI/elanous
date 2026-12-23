import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';
import {
  discoverRepoTestFiles,
  formatReleaseCompareSummary,
  isCustomerAppTest,
  orderCustomerAppsFirst,
  runPreReleaseCompare,
  validateCustomerAppInventory,
  type BatchExecutionResult,
} from './release-compare.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createRepoFixture(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'release-compare-test-'));
  tempDirs.push(root);
  execFileSync('git', ['init', '-q'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@elanous.local'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  for (const file of files) {
    const full = join(root, file);
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, `// ${file}\n`);
  }
  execFileSync('git', ['add', '.'], { cwd: root });
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root });
  return root;
}

function passingBatch(files: readonly string[]): BatchExecutionResult {
  const cases = files.map((file) => `<testsuite name="${file}"><testcase file="${file}" name="ok"/></testsuite>`).join('');
  return {
    ended: true,
    completedFiles: [...files],
    head: {
      log: `Ran ${files.length} tests across ${files.length} files.\n${files.length} pass\n0 fail\n`,
      junit: `<testsuites>${cases}</testsuites>`,
      files,
    },
  };
}

describe('release-compare', () => {
  test('discovers every test file including apps/desktop and apps/pwa and runs customer apps first', async () => {
    const files = [
      'src/release-loop/rehearsal.test.ts',
      'test/rules-contract.test.ts',
      'scripts/release-build.test.ts',
      'apps/pwa/src/app/page.test.tsx',
      'apps/desktop/src/browser-pane.test.ts',
    ];
    const repoRoot = createRepoFixture(files);
    const discovered = discoverRepoTestFiles(repoRoot);
    expect(discovered).toEqual([...files].sort());
    expect(discovered.filter(isCustomerAppTest)).toEqual([
      'apps/desktop/src/browser-pane.test.ts',
      'apps/pwa/src/app/page.test.tsx',
    ]);

    const executedBatches: string[][] = [];
    const result = await runPreReleaseCompare({
      repoRoot,
      batchSize: 2,
      runBatch: (batch) => {
        executedBatches.push([...batch]);
        return passingBatch(batch);
      },
    });

    expect(result.ok).toBe(true);
    expect(result.outcome).toBe('pass');
    expect(result.totalFiles).toBe(5);
    expect(result.measuredCount).toBe(5);
    expect(result.unmeasuredCount).toBe(0);
    expect(result.measuredCount + result.unmeasuredCount).toBe(result.totalFiles);
    expect(result.executionOrder).toEqual([
      'apps/desktop/src/browser-pane.test.ts',
      'apps/pwa/src/app/page.test.tsx',
      'scripts/release-build.test.ts',
      'src/release-loop/rehearsal.test.ts',
      'test/rules-contract.test.ts',
    ]);
    expect(executedBatches[0]).toEqual([
      'apps/desktop/src/browser-pane.test.ts',
      'apps/pwa/src/app/page.test.tsx',
    ]);
    expect(formatReleaseCompareSummary(result)).toContain('measured=5 · unmeasured=0 · total=5');
  });

  test('counts files left unrun by interrupted batches as unmeasured and sums to totalFiles', async () => {
    const files = [
      'apps/desktop/src/browser-pane.test.ts',
      'apps/pwa/src/app/page.test.tsx',
      'src/a.test.ts',
      'test/b.test.ts',
      'scripts/c.test.ts',
    ];
    const repoRoot = createRepoFixture(files);

    const result = await runPreReleaseCompare({
      repoRoot,
      batchSize: 3,
      runBatch: (batch, index) => {
        if (index === 0) {
          // Batch 0 completes only 2 of 3 files before being interrupted.
          return {
            ended: false,
            completedFiles: batch.slice(0, 2),
            reason: 'SIGKILL mid-batch',
          };
        }
        return passingBatch(batch);
      },
    });

    expect(result.ok).toBe(false);
    expect(result.outcome).toBe('unmeasured');
    expect(result.totalFiles).toBe(5);
    expect(result.measuredCount).toBe(4);
    expect(result.unmeasuredCount).toBe(1);
    expect(result.measuredCount + result.unmeasuredCount).toBe(result.totalFiles);
    expect(result.unmeasuredFiles).toEqual(['scripts/c.test.ts']);
  });

  test('fails if any test under apps/ is missing from the comparison inventory', async () => {
    const files = [
      'apps/desktop/src/browser-pane.test.ts',
      'apps/pwa/src/app/page.test.tsx',
      'src/a.test.ts',
      'test/b.test.ts',
      'scripts/c.test.ts',
    ];
    const repoRoot = createRepoFixture(files);

    const result = await runPreReleaseCompare({
      repoRoot,
      inventory: ['src/a.test.ts', 'test/b.test.ts', 'scripts/c.test.ts'],
      runBatch: () => {
        throw new Error('runBatch must not run when apps/ tests are missing from inventory');
      },
    });

    expect(result.ok).toBe(false);
    expect(result.outcome).toBe('fail');
    expect(result.missingAppTests).toEqual([
      'apps/desktop/src/browser-pane.test.ts',
      'apps/pwa/src/app/page.test.tsx',
    ]);
    expect(result.measuredCount + result.unmeasuredCount).toBe(result.totalFiles);
    expect(result.reason).toContain('missing 2 customer-app test(s)');
  });

  test('fails closed on empty repo, discovery error, and batch error', async () => {
    const emptyRepo = createRepoFixture(['README.md']);
    const emptyResult = await runPreReleaseCompare({ repoRoot: emptyRepo });
    expect(emptyResult.ok).toBe(false);
    expect(emptyResult.outcome).toBe('fail');

    const failDiscovery = await runPreReleaseCompare({
      repoRoot: emptyRepo,
      runGit: () => {
        throw new Error('git failed');
      },
    });
    expect(failDiscovery.ok).toBe(false);
    expect(failDiscovery.outcome).toBe('fail');

    const oneFileRepo = createRepoFixture(['apps/desktop/src/a.test.ts']);
    const crashedBatch = await runPreReleaseCompare({
      repoRoot: oneFileRepo,
      runBatch: () => {
        throw new Error('runner crashed');
      },
    });
    expect(crashedBatch.ok).toBe(false);
    expect(crashedBatch.outcome).toBe('unmeasured');
    expect(crashedBatch.measuredCount).toBe(0);
    expect(crashedBatch.unmeasuredCount).toBe(1);
    expect(crashedBatch.measuredCount + crashedBatch.unmeasuredCount).toBe(1);
  });

  test('orderCustomerAppsFirst and validateCustomerAppInventory normalize paths and deduplicate', () => {
    const ordered = orderCustomerAppsFirst([
      './src/x.test.ts',
      'apps\\pwa\\src\\a.test.tsx',
      'apps/desktop/src/browser-pane.test.ts',
      'apps/desktop/src/browser-pane.test.ts',
    ]);
    expect(ordered).toEqual([
      'apps/desktop/src/browser-pane.test.ts',
      'apps/pwa/src/a.test.tsx',
      'src/x.test.ts',
    ]);
    expect(validateCustomerAppInventory(ordered, ['src/x.test.ts']).ok).toBe(false);
  });
});
