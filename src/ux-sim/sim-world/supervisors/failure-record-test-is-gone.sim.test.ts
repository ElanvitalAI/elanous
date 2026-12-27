import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { simWorldScenarios } from './failure-record-test-is-gone.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { reportTests } from '../../../land-graph/train/known-tests.js';
import { knownTestTick } from '../../../land-graph/train/known-test-repair.js';
import { gitAt } from '../../../git-fs/smart-run.js';

test('failure records close only when the test file was removed from main', async () => {
  const root = mkdtempSync(join(tmpdir(), 'failure-gone-'));
  try {
    expect(await simWorldScenarios[0]!.run({ universeRoot: root, seed: 1, recorder: { event() {} } } as never)).toEqual({ ok: true });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a failed rename inspection keeps the failure open until the next tick', async () => {
  const root = mkdtempSync(join(tmpdir(), 'failure-gone-retry-'));
  try {
    const repo = join(root, 'repo');
    const state = join(root, 'state');
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Sim', '-c', 'user.email=sim@example.invalid', ...args], { cwd: repo, encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(repo, 'old.test.ts'), 'test("original", () => {});\n');
    git('add', '.'); git('commit', '-qm', 'original');
    git('mv', 'old.test.ts', 'new.test.ts'); git('commit', '-qm', 'rename');
    git('update-ref', 'refs/remotes/origin/main', git('rev-parse', 'HEAD'));
    const realGit = gitAt(repo);
    const failingGit: typeof realGit = (args, opts) => args[0] === 'diff-tree'
      ? { status: null, stdout: '', stderr: 'timeout', timedOut: true }
      : realGit(args, opts);
    const at = new Date('2026-12-25T00:00:00Z');
    reportTests(state, 'sim-main', at, ['old.test.ts > original']);
    const first = await knownTestTick(state, at, undefined, failingGit);
    expect(first.map(row => ({ testId: row.testId, closed: row.closed }))).toEqual([{ testId: 'old.test.ts > original', closed: undefined }]);
    const second = await knownTestTick(state, new Date(+at + 1000), undefined, realGit);
    expect(second.map(row => ({ testId: row.testId, closed: row.closed }))).toEqual([{ testId: 'new.test.ts > original', closed: undefined }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
