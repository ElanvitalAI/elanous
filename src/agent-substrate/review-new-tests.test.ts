import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gitAt } from '../git-fs/smart-run.js';
import { prNewTests } from './self-review-cli.js';
import { reviewPullRequest, reviewDiffCharLimit } from './pr-reviewer.js';
import { isProofFile, newFilesOf, wholePaths } from './review-new-tests.js';

const added = (path: string, text: string) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n${text.split('\n').map(line => `+${line}`).join('\n')}\n`;
const changed = (path: string, text: string) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+${text}\n`;

test('a full review read in parts shows the PR\'s new test beside every source part', async () => {
  const size = reviewDiffCharLimit() - 5_000, body = 'const covers = true;\n'.repeat(200) + 'END OF THE TEST';
  const prDiff = added('src/a.test.ts', body) + changed('src/one.ts', 'x'.repeat(size)) + changed('src/two.ts', 'y'.repeat(size));
  const context = [{ label: 'src/a.test.ts', body }, { label: 'src/one.ts', body: 'ONE' }, { label: 'src/two.ts', body: 'TWO' }];
  const read = async (newTests: string[], inputCapBytes?: number) => {
    const prompts: string[] = [];
    const result = await reviewPullRequest({ phaseIntent: 'x', prDiff, reviewerContext: context, newTests, ...(inputCapBytes ? { inputCapBytes } : {}) },
      async prompt => { prompts.push(String(prompt)); return 'VERDICT: PASS'; });
    expect(result.reviewed).toBe(true);
    return prompts.map(p => p.includes(`### src/a.test.ts\n${body}`));
  };
  const parts = await read([]);
  expect(parts.length).toBeGreaterThan(1);
  expect(parts).toContain(false); // what the reviewer of a source part missed
  expect(await read(newFilesOf(prDiff).filter(isProofFile))).toEqual(parts.map(() => true));
  expect(await read(['src/a.test.ts'], 900_000)).toEqual(parts.map(() => true));
});

test('new tests take only the room that is left, the smallest first, and never the place of a file of the diff', () => {
  const item = (label: string, n: number) => ({ label, body: 'x'.repeat(n) });
  const input = { prDiff: changed('src/one.ts', 'x'), phaseIntent: '', reviewerContext: [item('src/one.ts', 10_000), item('src/b.test.ts', 30_000), item('src/a.test.ts', 5_000), item('src/note.ts', 10)],
    newTests: ['src/a.test.ts', 'src/b.test.ts'] };
  expect([...wholePaths(input)].sort()).toEqual(['src/a.test.ts', 'src/b.test.ts', 'src/one.ts']);
  expect([...wholePaths({ ...input, inputCapBytes: 60_000 })].sort()).toEqual(['src/a.test.ts', 'src/one.ts']);
  expect([...wholePaths({ ...input, inputCapBytes: 45_000 })]).toEqual(['src/one.ts']);
  expect([...wholePaths({ ...input, reviewerContext: [...input.reviewerContext, item('src/huge.test.ts', 400_000)], newTests: [...input.newTests, 'src/huge.test.ts'] })]).not.toContain('src/huge.test.ts');
  // Korean text is three bytes a letter: the shorter string can be the larger file.
  expect([...wholePaths({ ...input, reviewerContext: [{ label: 'src/k.test.ts', body: '가'.repeat(4_000) }, item('src/a.test.ts', 5_000)], newTests: ['src/a.test.ts', 'src/k.test.ts'], inputCapBytes: 46_000 })].sort()).toEqual(['src/a.test.ts', 'src/one.ts']);
  expect(['src/ux-sim/sim-world/a/b.ts', 'src/x.sim.test.ts', 'src/x.ts', 'graphs/x.yaml'].map(isProofFile)).toEqual([true, true, false, false]);
});

test('on a real repository the list is every new test that fits, and without git the ones the delta shows', () => {
  const root = mkdtempSync(join(tmpdir(), 'new-tests-'));
  try {
    const run = gitAt(root), git = (...args: string[]): string => {
      const r = run(['-c', 'user.name=T', '-c', 'user.email=t@example.com', ...args]);
      if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
      return r.stdout.trim();
    };
    const put = (path: string, text: string): void => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
    git('init', '-q', '-b', 'main'); put('src/old.test.ts', 'old'); git('add', '-A'); git('commit', '-qm', 'base'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const small = Array.from({ length: 17 }, (_, n) => `src/s${n}.test.ts`);
    for (const path of small) put(path, `test ${path}`);
    put('src/huge.test.ts', 'x'.repeat(400_000)); put('src/ux-sim/sim-world/a/b.ts', 'scene'); put('src/x.ts', 'code'); put('src/old.test.ts', 'changed');
    git('add', '-A'); git('commit', '-qm', 'the PR');
    const head = git('rev-parse', 'HEAD'), seen = ['src/s3.test.ts'];
    expect(prNewTests(run, head, 'main', []).sort()).toEqual([...small, 'src/ux-sim/sim-world/a/b.ts'].sort());
    expect(prNewTests(undefined, head, 'main', seen)).toEqual(seen);
    expect(prNewTests(() => ({ status: 128, stdout: '', stderr: 'fatal', timedOut: false }) as never, head, 'main', seen)).toEqual(seen);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
