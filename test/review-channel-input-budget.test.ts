import { expect, test } from 'bun:test';
import { reviewPullRequest } from '../src/agent-substrate/pr-reviewer.js';

test('acp-agy review retains the complete 41k diff within the channel limit', async () => {
  const diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n' + '+x'.repeat(20_500) + '\n';
  const prompts: string[] = [];
  const result = await reviewPullRequest({ prDiff: diff, phaseIntent: 'Review changes', inputCapBytes: 200_000,
    reviewerContext: [{ label: 'src/a.ts', body: 'c'.repeat(314_000) }] }, async prompt => {
    prompts.push(prompt);
    return 'VERDICT: PASS\nMUST-FIX: none\nSHOULD-FIX: none';
  });
  expect(result.reviewed).toBe(true);
  expect(prompts).not.toHaveLength(0);
  for (const prompt of prompts) {
    expect(Buffer.byteLength(prompt) <= 200_000).toBe(true);
    expect(prompt).toContain(diff);
  }
});

test('multiple large context items yield to the complete diff', async () => {
  const diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n' + '+x'.repeat(20500) + '\n';
  const prompts: string[] = [];
  const result = await reviewPullRequest({ prDiff: diff, phaseIntent: 'Review', inputCapBytes: 200000,
    reviewerContext: [{ label: 'src/a.ts', body: 'c'.repeat(314000) }, { label: 'src/a.ts', body: 'd'.repeat(314000) }] }, async prompt => {
    prompts.push(prompt);
    return 'VERDICT: PASS';
  });
  expect(result.reviewed).toBe(true);
  expect(result.contextBudget?.truncated).toBe(true);
  expect(prompts.length).toBe(1);
  expect(prompts[0]).toContain(diff);
  expect(Buffer.byteLength(prompts[0]!) <= 200000).toBe(true);
  expect(prompts[0]).toContain('Reviewer context is incomplete');
});

test('chunked diff has priority over large multibyte context', async () => {
  const diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n' + '+line of code\n'.repeat(20000);
  const prompts: string[] = [];
  const result = await reviewPullRequest({ prDiff: diff, phaseIntent: 'Review', inputCapBytes: 200000,
    reviewerContext: [{ label: 'src/a.ts', body: '한'.repeat(120000) }, { label: 'src/a.ts', body: '글'.repeat(120000) }] }, async prompt => {
    prompts.push(prompt);
    return 'VERDICT: PASS';
  });
  expect(result.reviewed).toBe(true);
  expect(prompts.slice(1)).not.toHaveLength(0);
  expect(prompts.map(p => p.split('## PR diff\n')[1] ?? '').join('')).toBe(diff);
  expect(prompts.every(p => Buffer.byteLength(p) <= 200000)).toBe(true);
});

test('explicit whole files stay complete while other context is bounded', async () => {
  const diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n+x\n';
  const whole = 'whole-file-proof\n'.repeat(1000);
  const prompts: string[] = [];
  const result = await reviewPullRequest({ prDiff: diff, phaseIntent: 'Review', inputCapBytes: 60000, wholeFiles: ['src/proof.ts'],
    reviewerContext: [{ label: 'src/proof.ts', body: whole }, { label: 'src/a.ts', body: '한'.repeat(60000) }] }, async prompt => {
    prompts.push(prompt); return 'VERDICT: PASS';
  });
  expect(result.reviewed).toBe(true);
  expect(prompts.length).toBe(1);
  expect(prompts[0]).toContain(`### src/proof.ts\n${whole}`);
  expect(prompts[0]).toContain(diff);
  expect(Buffer.byteLength(prompts[0]!)).toBeLessThanOrEqual(60000);
});

test('a truncation-only review is retried rather than accepted as a verdict', async () => {
  let calls = 0;
  const result = await reviewPullRequest({ prDiff: 'diff --git a/a b/a\n--- a/a\n+++ b/a\n+x\n', phaseIntent: 'Review', inputCapBytes: 200_000 }, async () => {
    calls++;
    return calls === 1 ? 'VERDICT: FAIL\nMUST-FIX:\n- The review input was truncated.' : 'VERDICT: PASS';
  });
  expect(calls).toBe(2);
  expect(result.verdict).toBe('pass');
});

test('a truncation-only explanation is retried', async () => {
  let calls = 0;
  const result = await reviewPullRequest({ prDiff: '+x', phaseIntent: 'Review', inputCapBytes: 200000 }, async () => {
    calls++;
    return calls === 1 ? 'VERDICT: FAIL\nMUST-FIX:\n- The supplied diff is truncated; I cannot review it.' : 'VERDICT: PASS';
  });
  expect(calls).toBe(2);
  expect(result.verdict).toBe('pass');
});

test('a real code finding alongside truncation remains a verdict', async () => {
  let calls = 0;
  const result = await reviewPullRequest({ prDiff: '+x', phaseIntent: 'Review', inputCapBytes: 200_000 }, async () => {
    calls++;
    return 'VERDICT: FAIL\nMUST-FIX:\n- The review input was truncated.\n- src/a.ts: the return value is wrong.';
  });
  expect(calls).toBe(1);
  expect(result.verdict).toBe('fail');
  expect(result.mustFix).toContain('src/a.ts: the return value is wrong.');
});

test('repeated truncation does not become a completed review', async () => {
  let calls = 0;
  const result = await reviewPullRequest({ prDiff: '+x', phaseIntent: 'Review', inputCapBytes: 200_000 }, async () => {
    calls++;
    return 'VERDICT: FAIL\nMUST-FIX:\n- The review input was truncated.';
  });
  expect(calls).toBe(2);
  expect(result.reviewed).toBe(false);
});

test('multibyte diff exceeding the byte cap is split without loss', async () => {
  const diff = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n' + '+한'.repeat(30000) + '\n';
  const prompts: string[] = [];
  const result = await reviewPullRequest({ prDiff: diff, phaseIntent: 'Review', inputCapBytes: 60000 }, async prompt => {
    prompts.push(prompt); return 'VERDICT: PASS';
  });
  expect(result.reviewed).toBe(true);
  expect(prompts.slice(1)).not.toHaveLength(0);
  expect(prompts.every(p => Buffer.byteLength(p) <= 60000)).toBe(true);
  expect(prompts.map(p => p.split('## PR diff\n')[1] ?? '').join('')).toBe(diff);
});

test('oversized single-file diff is reviewed losslessly in bounded chunks', async () => {
  const diff = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n' + '+line of code\n'.repeat(20_000);
  const prompts: string[] = [];
  const result = await reviewPullRequest({ prDiff: diff, phaseIntent: 'Review', inputCapBytes: 200_000 }, async prompt => {
    prompts.push(prompt);
    return 'VERDICT: PASS';
  });
  expect(result.reviewed).toBe(true);
  expect(result.diffBudget?.truncated).toBe(false);
  expect(prompts.slice(1)).not.toHaveLength(0);
  expect(prompts.every(prompt => Buffer.byteLength(prompt) <= 200_000)).toBe(true);
});

test('delta source slices each retain the complete repair diff', async () => {
  const diff = 'diff --git a/x b/x\n@@ -1 +1 @@\n-old\n+repair\n';
  const body = '시작\n' + '🙂'.repeat(30000) + '\n끝';
  const prompts: string[] = [];
  const result = await reviewPullRequest({ phaseIntent: 'stack', deltaReview: true, prDiff: diff,
    inputCapBytes: 80000, reviewerContext: [{ label: 'x', body }] }, async prompt => {
    prompts.push(prompt); return 'VERDICT: PASS';
  });
  expect(result.reviewed).toBe(true);
  expect(prompts.slice(1)).not.toHaveLength(0);
  expect(prompts.every(p => p.includes(diff) && Buffer.byteLength(p) <= 80000)).toBe(true);
  expect(prompts.map(p => p.match(/🙂/gu)?.length ?? 0).reduce((a, b) => a + b)).toBe(30000);
  expect(prompts[0]).toContain('시작');
  expect(prompts.at(-1)).toContain('끝');
});
