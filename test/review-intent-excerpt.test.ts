import { expect, test } from 'bun:test';
import { reviewPullRequest } from '../src/agent-substrate/pr-reviewer.js';
import { runSelfReviewCliCommand } from '../src/agent-substrate/self-review-cli.js';
import { HEAD_B, HEAD_NORMAL, OPTS, harness, isolateReviewState } from '../src/agent-substrate/self-review-cli-test-fixture.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const state = isolateReviewState();

const diff = 'diff --git a/src/index.ts b/src/index.ts\n--- a/src/index.ts\n+++ b/src/index.ts\n@@ -501,1 +501,1 @@\n-oldValue\n+newValue\n';

test('delta review bounds a 900 KB intent file within the terra policy cap and preserves intent lines and complete diff hunks', async () => {
  const lines = Array.from({ length: 9000 }, (_, i) => i === 500 ? 'const INTENT_SENTINEL = 42;' : `// ${String(i).padStart(4, '0')} ${'x'.repeat(90)}`);
  const body = lines.join('\n');
  const prompts: string[] = [];
  const result = await reviewPullRequest({ deltaReview: true, requireFullDiff: true, inputCapBytes: 1_000_000, phaseIntent: 'Review src/index.ts:501', intentExcerptTargets: 'Review src/index.ts:501', prDiff: diff,
    reviewerContext: [{ label: 'src/index.ts', body }] }, async prompt => { prompts.push(prompt); return 'VERDICT: pass\nMUST-FIX: none\nSHOULD-FIX: none'; });
  expect(result.reviewed).toBe(true);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('const INTENT_SENTINEL = 42;');
  expect(prompts[0]).toContain(diff);
  expect(prompts[0]).not.toContain(body);
  expect(Buffer.byteLength(prompts[0]!) < 1_000_000).toBe(true);
});

test('keeps the intent line and complete diff when trimming, or refuses before calling', async () => {
  const rows = Array.from({ length: 80 }, (_, i) => i === 39 ? 'const REQUIRED = 1;' : `// ${'z'.repeat(600)}`);
  const input = { deltaReview: true, requireFullDiff: true, inputCapBytes: 15_000, phaseIntent: 'Review src/index.ts:40', intentExcerptTargets: 'Review src/index.ts:40', prDiff: diff,
    reviewerContext: [{ label: 'src/index.ts', body: rows.join('\n') }, { label: 'pack', body: 'pack '.repeat(5000), optionalContextPack: true }] };
  const prompts: string[] = [];
  const reviewed = await reviewPullRequest(input, async prompt => { prompts.push(prompt); return 'VERDICT: PASS'; });
  expect(reviewed.reviewed).toBe(true);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain('const REQUIRED = 1;');
  expect(prompts[0]).toContain(diff);
  expect(Buffer.byteLength(prompts[0]!) <= 15_000).toBe(true);
  expect(reviewed.droppedParts?.join(' ')).toContain('context-pack-first-then-unchanged-neighbours');
  let calls = 0;
  const tooLarge = await reviewPullRequest({ ...input, prDiff: diff + '+unchanged-diff-evidence\n'.repeat(2000) }, async () => { calls++; return 'VERDICT: PASS'; });
  expect(tooLarge.reviewed).toBe(false);
  expect(tooLarge.inputTooLarge).toBe(true);
  expect(calls).toBe(0);
});

test('unreadable and invalid intent targets do not become successful reviews', async () => {
  for (const target of ['src/missing.ts:1', 'src/index.ts:0', 'src/index.ts:999']) {
    let calls = 0;
    const result = await reviewPullRequest({ requireFullDiff: true, intentExcerptTargets: target, phaseIntent: target,
      inputCapBytes: 200_000, prDiff: diff, readReferencedFile: path => path === 'src/index.ts' ? { kind: 'ok', contents: 'only one line' } : { kind: 'missing' } },
    async () => { calls++; return 'VERDICT: PASS'; });
    expect(result.reviewed).toBe(false);
    expect(calls).toBe(0);
  }
});

test('delta CLI sends the explicit intent target through the real reviewer', async () => {
  mkdirSync(join(state.root, 'review-results'), { recursive: true });
  writeFileSync(join(state.root, 'review-results', `baseline-5502-${HEAD_NORMAL.slice(0, 12)}.json`), JSON.stringify({
    pr: '5502', headCommit: HEAD_NORMAL, reviewed: true, verdict: 'fail', mustFix: ['Prior finding'], reviewInputChars: 100_000, reviewDurationMs: 60_000,
  }));
  const body = Array.from({ length: 9000 }, (_, i) => i === 500 ? 'const CLI_SENTINEL = 42;' : `// ${String(i).padStart(4, '0')} ${'x'.repeat(90)}`).join('\n');
  const h = harness();
  const original = h.deps.gh;
  h.deps.gh = (args, timeout) => {
    if (args[0] === 'api' && (args[1] ?? '').includes('/contents/')) return { status: 0, stdout: body, stderr: '' };
    if (args[0] === 'api' && (args[1] ?? '').includes('/compare/')) return args.includes('Accept: application/vnd.github.diff')
      ? { status: 0, stdout: diff, stderr: '' }
      : { status: 0, stdout: JSON.stringify({ status: 'ahead', merge_base_commit: { sha: HEAD_NORMAL }, ahead_by: 1, commits: [{ sha: HEAD_B, parents: [{ sha: HEAD_NORMAL }] }] }), stderr: '' };
    const result = original(args, timeout);
    if (args[0] === 'pr' && args[1] === 'view' && result.status === 0 && (args[args.indexOf('--json') + 1] ?? '').includes('headRefOid'))
      return { ...result, stdout: JSON.stringify({ ...JSON.parse(result.stdout), headRefOid: HEAD_B }) };
    return result;
  };
  const prompts: string[] = [];
  h.deps.reviewPullRequest = reviewPullRequest;
  h.deps.makeApiLlm = (_model, options) => async prompt => {
    options?.onResolved?.('fake-api', 'gpt-custom-terra');
    prompts.push(prompt);
    return 'VERDICT: PASS\nREQUIREMENTS:\n- DELTA-FINDING 1: FIXED — evidence: src/index.ts:501';
  };
  const outcome = await runSelfReviewCliCommand(['5502'], { ...OPTS, intent: 'Review src/index.ts:501', model: 'gpt-custom-terra', json: true, sinceReview: 'baseline' }, h.deps);
  expect(prompts).not.toEqual([]);
  expect(prompts[0]).toContain('CLI_SENTINEL');
  expect(prompts[0]).toContain(diff);
  expect(prompts[0]!.includes(body)).toBe(false);
  expect(Buffer.byteLength(prompts[0]!) < 1_000_000).toBe(true);
  expect(outcome.results[0]?.reviewed).toBe(true);
  const second = await runSelfReviewCliCommand(['5502'], { ...OPTS, intent: 'Review src/index.ts:501', model: 'gpt-custom-terra', json: true, sinceReview: 'baseline' }, h.deps);
  expect(second.results[0]?.reviewed).toBe(true);
  expect(prompts).toHaveLength(2);
  expect(prompts[1]).toContain('CLI_SENTINEL');
  expect(prompts[1]).toContain(diff);
  expect(Buffer.byteLength(prompts[1]!) < 1_000_000).toBe(true);
});

test('includes a bounded enclosing function and merges duplicate intent lines', async () => {
  const body = [...Array(30).fill('// before'), 'function selected() {', ...Array(22).fill('  const INSIDE_FUNCTION = 1;'), '  return 7;', '}', ...Array(30).fill('// after')].join('\n');
  let prompt = '';
  const result = await reviewPullRequest({ requireFullDiff: true, inputCapBytes: 200_000, phaseIntent: 'check function',
    intentExcerptTargets: 'src/index.ts:54 src/index.ts:54', prDiff: diff, reviewerContext: [{ label: 'src/index.ts', body }] },
    async value => { prompt = value; return 'VERDICT: PASS'; });
  expect(result.reviewed).toBe(true);
  expect(prompt).toContain('31: function selected() {');
  expect(prompt).toContain('54:   return 7;');
  expect(prompt.split('31: function selected() {')).toHaveLength(2);
});
