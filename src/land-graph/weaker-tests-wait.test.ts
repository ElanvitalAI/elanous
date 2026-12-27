import { describe, expect, test } from 'bun:test';
import { weakerTestsDiff, createLiveReviewHold, loadReviewHoldPolicy, writeReviewWaiver } from './review-hold.js';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import type { GitRun } from '../git-fs/smart-run.js';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const patch = (body: string) => `diff --git a/a.test.ts b/a.test.ts\n--- a/a.test.ts\n+++ b/a.test.ts\n@@ -1 +1 @@\n${body}\n`;
const reader = (output: { status: number | null; stdout: string; stderr: string; timedOut?: true }): GitRun =>
  args => args[0] === 'merge-base' ? { status: 0, stdout: base, stderr: '' } : output;
const read = (diff: string) => weakerTestsDiff(reader({ status: 0, stdout: diff, stderr: '' }), head, 'origin/main');

function withGate(run: (f: { commit: (path: string, text: string) => string; admission: (head: string, files: string[], withRepo?: boolean) => ReturnType<ReturnType<typeof createLiveReviewHold>['admission']>; waive: (head: string) => void }) => void) {
  const root = mkdtempSync(join(tmpdir(), 'weaker-gate-'));
  try {
    const repo = join(root, 'repo'); const state = join(root, 'state'); const receipt = join(root, 'receipt');
    mkdirSync(repo); mkdirSync(state); mkdirSync(receipt);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.test');
    writeFileSync(join(repo, 'sample.test.ts'), "test.skip('one', fn);\ntest('two', fn);\n");
    mkdirSync(join(repo, 'tests'), { recursive: true });
    writeFileSync(join(repo, 'tests/foo.ts'), "test('one', () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\n");
    mkdirSync(join(repo, 'src/__tests__'), { recursive: true });
    writeFileSync(join(repo, 'src/__tests__/helper.ts'), "test('nested', () => {\n  expect(1).toBe(1);\n});\n");
    git('add', '.'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    const policy = loadReviewHoldPolicy(); const pr = 12345;
    const commit = (path: string, text: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text);
      git('add', '-A'); git('commit', '-qm', 'change'); return git('rev-parse', 'HEAD');
    };
    const admission = (head: string, files: string[], withRepo = true) => {
      const bytes = JSON.stringify({ pr, head, host: 'fixture', status: 'GREEN', security: { status: 'OK', candidates: [] } });
      writeFileSync(join(receipt, 'receipt.json'), bytes);
      writeFileSync(join(receipt, 'SUMMARY.json'), JSON.stringify({ pr, head, host: 'fixture', status: 'GREEN', receipt: join(receipt, 'receipt.json'), receiptSha256: createHash('sha256').update(bytes).digest('hex') }));
      return createLiveReviewHold({ stateRoot: state, configRoot: state, ...(withRepo ? { winRepo: repo } : {}), policy: () => policy,
        postLand: () => true, accept: () => true, carries: () => ({ same: false, unmeasured: false, reason: 'different' }) }).admission({ number: pr, head, title: 'change', files }, receipt, null);
    };
    const waive = (head: string) => writeReviewWaiver(state, policy, { pr, head, by: 'DIRECTOR', via: 'tty', reason: `@${head.slice(0, 12)} TEST-DELETE-${pr}: accepted` });
    run({ commit, admission, waive });
  } finally { rmSync(root, { recursive: true, force: true }); }
}

describe('live weaker test admission', () => {
  test('a skip moved between tests still holds', () => withGate(({ commit, admission }) => {
    const head = commit('sample.test.ts', "test('one', fn);\ntest.skip('two', fn);\n");
    const result = admission(head, ['sample.test.ts']);
    expect(result.admit).toBe(false); expect(result.why).toContain('added test skip');
  }));
  test('missing repository is unknown and holds', () => withGate(({ commit, admission }) => {
    const head = commit('sample.test.ts', "test('one', fn);\n");
    const result = admission(head, ['sample.test.ts'], false);
    expect(result.admit).toBe(false); expect(result.why).toContain('test diff unreadable');
  }));
  test('exact-head ruling releases an unreadable diff, not a different head', () => withGate(({ admission, waive }) => {
    const head = 'f'.repeat(40); const other = 'e'.repeat(40);
    expect(admission(head, ['sample.test.ts']).why).toContain('test diff unreadable');
    waive(other); expect(admission(head, ['sample.test.ts']).admit).toBe(false);
    waive(head); expect(admission(head, ['sample.test.ts']).admit).toBe(true);
  }));
  test('product code inside tests directory is not a test-only change', () => withGate(({ commit, admission }) => {
    const head = commit('src/tests/service.ts', "export const example = 'test.skip(';\n");
    expect(admission(head, ['src/tests/service.ts']).admit).toBe(true);
  }));
  test('unsuffixed test files inside test directories still hold when weakened', () => withGate(({ commit, admission }) => {
    const fewerHead = commit('tests/foo.ts', "test('one', () => {\n  expect(1).toBe(1);\n});\n");
    const fewer = admission(fewerHead, ['tests/foo.ts']);
    expect(fewer.admit).toBe(false); expect(fewer.why).toContain('fewer test checks');

    const skipHead = commit('tests/foo.ts', "test.skip('one', () => {\n  expect(1).toBe(1);\n  expect(2).toBe(2);\n});\n");
    const skipped = admission(skipHead, ['tests/foo.ts']);
    expect(skipped.admit).toBe(false); expect(skipped.why).toContain('added test skip');

    const nestedHead = commit('src/__tests__/helper.ts', "test.skip('nested', () => {});\n");
    const nested = admission(nestedHead, ['src/__tests__/helper.ts']);
    expect(nested.admit).toBe(false); expect(nested.why).toContain('added test skip');
  }));
});

describe('weaker test diff', () => {
  test('counts checks and skips without calling a balanced edit weaker', () => {
    expect(read(patch('-expect(1).toBe(1);\n+expect(2).toBe(2);'))).toBeNull();
    expect(read(patch('-expect(1).toBe(1);'))).toBe('fewer test checks');
    expect(read(patch('-test("x", fn);\n+test.skip("x", fn);'))).toBe('added test skip');
    expect(read(`diff --git a/test_sample.py b/test_sample.py\n--- a/test_sample.py\n+++ b/test_sample.py\n@@ -2,0 +3 @@\n+@unittest.skip("wip")\n`)).toBe('added test skip');
    expect(read(`diff --git a/test_sample.py b/test_sample.py\n--- a/test_sample.py\n+++ b/test_sample.py\n@@ -2,0 +3 @@\n+@unittest.skipIf(True, "wip")\n`)).toBe('added test skip');
    expect(read(`diff --git a/a.test.ts b/a.test.ts\ndeleted file mode 100644\n--- a/a.test.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-test('x', fn);\n`)).toBe('deleted test file');
  });
  test('unknown, failed, empty, timeout and malformed are unreadable', () => {
    for (const output of [
      { status: 1, stdout: '', stderr: 'failed' },
      { status: null, stdout: '', stderr: 'timeout', timedOut: true as const },
      { status: 0, stdout: '', stderr: '' },
      { status: 0, stdout: 'unknown', stderr: '' },
      { status: 0, stdout: 'diff --git broken line', stderr: '' },
    ]) expect(weakerTestsDiff(reader(output), head, 'origin/main')).toBe('test diff unreadable');
    expect(weakerTestsDiff(() => { throw new Error('read failed'); }, head, 'origin/main')).toBe('test diff unreadable');
    expect(weakerTestsDiff(reader({ status: 0, stdout: patch('+expect(1)'), stderr: '' }), '', 'origin/main')).toBe('test diff unreadable');
  });
});
