import { expect, test } from 'bun:test';
import { reviewDiffCharLimit, reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { loadReviewerContext } from '../../../agent-substrate/self-review-context.js';
import { createRepositoryReferencedFileReader } from '../../../self-implement/goal-file-reader.js';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { simWorldScenarios } from './review-context-missing-files.js';
import type { SimWorldScenarioContext } from '../types.js';
import { simCli } from '../../in-process-cli.js';

const path = 'src/example.ts';
const diff = `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+export const example = true;\n`;

test('registered scene runs in the tree CLI test universe', async () => {
  const root = mkdtempSync(join(tmpdir(), 'review-context-cli-'));
  try {
    const id = simWorldScenarios[0]!.id;
    for (const seed of [1, 2, 3]) {
      const result = await simCli(['--config-dir', root, 'sim', 'world', 'run', 'judge', '--only', id, '--seed', String(seed)],
        { mode: 'spawn', stateRoot: root, configRoot: root, allowPaths: [['sim', 'world', 'run']], timeoutMs: 60_000 });
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain(id);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
}, 90_000);

test('scene drives the actual self review handler in an isolated universe', async () => {
  const universeRoot = mkdtempSync(join(tmpdir(), 'review-context-'));
  try {
    const ctx = { universeRoot, recorder: { event() {} } } as unknown as SimWorldScenarioContext;
    expect(await simWorldScenarios[0]!.run(ctx)).toEqual({ ok: true });
  } finally { rmSync(universeRoot, { recursive: true, force: true }); }
});

test('rejects a missing-file claim contradicted by the delivered diff', async () => {
  let prompt = '';
  const fileBody = 'source body\n'.repeat(3000);
  const result = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review', reviewerContext: [{ label: path, body: fileBody }, { label: 'notes', body: 'x'.repeat(20000) }] }, async value => {
    prompt = value;
    return `VERDICT: FAIL\nMUST-FIX:\n- ${path} was not provided`;
  });
  expect(prompt).toContain(diff);
  expect(prompt).toContain(fileBody);
  expect(result.contextBudget?.truncated).toBe(true);
  expect(result.reviewed).toBe(false);
  expect(result.failureReason).toContain(path);
  expect(result.mustFix).toEqual([]);
});

test('preserves an absolute context path for a changed file', async () => {
  const root = mkdtempSync(join(process.cwd(), '.review-context-absolute-'));
  try {
    const absolute = join(root, path);
    const changedPath = relative(process.cwd(), absolute);
    const changedDiff = `diff --git a/${changedPath} b/${changedPath}\n+example\n`;
    const body = 'absolute context\n'.repeat(3000);
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(absolute, body);
    const loaded = loadReviewerContext({ context: [absolute] }, createRepositoryReferencedFileReader(root));
    expect(loaded.failed).toEqual([]);
    let prompt = '';
    await reviewPullRequest({ prDiff: changedDiff, phaseIntent: 'review', reviewerContext: loaded.items }, async value => {
      prompt = value;
      return 'VERDICT: PASS';
    });
    expect(prompt.includes(body)).toBe(true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('preserves the existing budget for an unrelated absolute path with the same suffix', async () => {
  const root = mkdtempSync(join(process.cwd(), '.review-context-unrelated-'));
  try {
    const absolute = join(root, 'nested', path);
    const changedPath = relative(process.cwd(), join(root, path));
    const changedDiff = `diff --git a/${changedPath} b/${changedPath}\n+example\n`;
    const body = 'absolute context\n'.repeat(3000);
    mkdirSync(join(root, 'nested', 'src'), { recursive: true });
    writeFileSync(absolute, body);
    const loaded = loadReviewerContext({ context: [absolute] }, createRepositoryReferencedFileReader(root));
    expect(loaded.failed).toEqual([]);
    let prompt = '';
    await reviewPullRequest({ prDiff: changedDiff, phaseIntent: 'review', reviewerContext: loaded.items }, async value => {
      prompt = value;
      return 'VERDICT: PASS';
    });
    expect(prompt.includes(body)).toBe(false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('rejects a uniquely named file claim in Korean', async () => {
  const result = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review' }, async () => 'VERDICT: FAIL\nMUST-FIX:\n- example.ts 구현이 제공되지 않아 기존 blocker 유지');
  expect(result.reviewed).toBe(false);
  expect(result.failureReason).toContain(path);
  expect(result.mustFix).toEqual([]);
});

test('renamed file context and verdict use the delivered new path', async () => {
  const renamed = `diff --git a/src/old.ts b/${path}\nsimilarity index 100%\nrename from src/old.ts\nrename to ${path}\n`;
  const context = 'renamed body\n'.repeat(3000);
  let prompt = '';
  const result = await reviewPullRequest({ prDiff: renamed, phaseIntent: 'review', reviewerContext: [{ label: path, body: context }] }, async value => {
    prompt = value;
    return `VERDICT: FAIL\nMUST-FIX:\n- ${path} was not provided`;
  });
  expect(prompt).toContain(renamed);
  expect(prompt).toContain(context);
  expect(result.reviewed).toBe(false);
  expect(result.failureReason).toContain(path);
});

test('chunked review rejects only a contradictory pass and preserves its context file', async () => {
  const body = 'x'.repeat(Math.floor(reviewDiffCharLimit() * 3 / 4));
  const first = `diff --git a/${path} b/${path}\n+${body}\n`;
  const second = `diff --git a/src/other.ts b/src/other.ts\n+${body}\n`;
  const context = 'full context\n'.repeat(3000);
  const prompts: string[] = [];
  const result = await reviewPullRequest({ prDiff: first + second, phaseIntent: 'review', reviewerContext: [{ label: `./${path}`, body: context }] }, async prompt => {
    prompts.push(prompt);
    return prompt.includes(first) ? `VERDICT: FAIL\nMUST-FIX:\n- ${path} was not provided` : 'VERDICT: PASS';
  });
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toContain(first);
  expect(prompts[0]).toContain(context);
  expect(prompts[1]).not.toContain(context);
  expect(result.reviewed).toBe(false);
  expect(result.failureReason).toContain(path);
  expect(result.mustFix).toEqual([]);
});

test('routes absolute changed-file context only to its chunk', async () => {
  const body = 'x'.repeat(Math.floor(reviewDiffCharLimit() * 3 / 4));
  const first = `diff --git a/${path} b/${path}\n+${body}\n`;
  const second = `diff --git a/src/other.ts b/src/other.ts\n+${body}\n`;
  const context = 'full context\n'.repeat(3000);
  const prompts: string[] = [];
  await reviewPullRequest({ prDiff: first + second, phaseIntent: 'review', reviewerContext: [{ label: join(process.cwd(), path), body: context }] }, async prompt => {
    prompts.push(prompt);
    return 'VERDICT: PASS';
  });
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).toContain(context);
  expect(prompts[1]).not.toContain(context);
});

test('does not reject a missing-file claim when its diff was only partially delivered', async () => {
  const largeDiff = diff + '+long line\n'.repeat(10000);
  let prompt = '';
  const result = await reviewPullRequest({ prDiff: largeDiff, phaseIntent: 'review' }, async value => {
    prompt = value;
    return `VERDICT: FAIL\nMUST-FIX:\n- ${path} was not provided`;
  });
  expect(prompt).not.toContain(largeDiff);
  expect(result.diffBudget?.truncated).toBe(true);
  expect(result.reviewed).toBe(true);
  expect(result.mustFix).toEqual([`${path} was not provided`]);
});

test('preserves a genuine missing-file finding and ordinary verdict', async () => {
  const missing = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review' }, async () => 'VERDICT: FAIL\nMUST-FIX:\n- src/absent.ts was not provided');
  expect(missing.reviewed).toBe(true);
  expect(missing.verdict).toBe('fail');
  expect(missing.mustFix).toEqual(['src/absent.ts was not provided']);
  const distinct = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review' }, async () => `VERDICT: FAIL\nMUST-FIX:\n- ${path} is present; src/absent.ts was not provided`);
  expect(distinct.reviewed).toBe(true);
  expect(distinct.verdict).toBe('fail');
  const parameter = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review' }, async () => `VERDICT: FAIL\nMUST-FIX:\n- ${path} accepts a parameter that was not provided`);
  expect(parameter.reviewed).toBe(true);
  expect(parameter.verdict).toBe('fail');
  const normal = await reviewPullRequest({ prDiff: diff, phaseIntent: 'review' }, async () => 'VERDICT: PASS');
  expect(normal.reviewed).toBe(true);
  expect(normal.verdict).toBe('pass');
});

test('preserves a missing full source finding when only a modification diff is delivered', async () => {
  const partial = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
  const result = await reviewPullRequest({ prDiff: partial, phaseIntent: 'review' }, async () => `VERDICT: FAIL\nMUST-FIX:\n- ${path} source was not provided`);
  expect(result.reviewed).toBe(true);
  expect(result.mustFix).toEqual([`${path} source was not provided`]);
});

test('rejects independent missing claims for two delivered diffs on one line', async () => {
  const other = 'src/other.ts';
  const both = diff + diff.replaceAll(path, other);
  const result = await reviewPullRequest({ prDiff: both, phaseIntent: 'review' }, async () => `VERDICT: FAIL\nMUST-FIX:\n- ${path} was not provided, ${other} was not provided`);
  expect(result.reviewed).toBe(false);
  expect(result.failureReason).toContain(path);
});

test('preserves Korean missing source and code findings for modification diffs', async () => {
  const partial = `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-old\n+new\n`;
  for (const noun of ['소스가', '코드가']) {
    const finding = `${path} ${noun} 제공되지 않아 검증할 수 없다`;
    const result = await reviewPullRequest({ prDiff: partial, phaseIntent: 'review' }, async () => `VERDICT: FAIL\nMUST-FIX:\n- ${finding}`);
    expect(result.reviewed).toBe(true);
    expect(result.mustFix).toEqual([finding]);
  }
});

test('rejects individually connected missing claims for delivered files', async () => {
  const a = 'src/a.ts';
  const b = 'src/b.ts';
  const both = diff.replaceAll(path, a) + diff.replaceAll(path, b);
  for (const separator of [', ', '; ', '\n', ' and ']) {
    const finding = `${a} was not provided${separator}${b} was not provided`;
    const result = await reviewPullRequest({ prDiff: both, phaseIntent: 'review' }, async () => `VERDICT: FAIL\nMUST-FIX:\n- ${finding}`);
    expect(result.reviewed).toBe(false);
    expect(result.failureReason).toContain(a);
  }
});
