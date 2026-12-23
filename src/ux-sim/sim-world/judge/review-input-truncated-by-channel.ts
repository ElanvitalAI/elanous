import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import { reviewInputCap } from '../../../agent-substrate/self-review-cli.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-INPUT-TRUNCATED-BY-CHANNEL',
  title: 'Review input respects channel limits without losing diff',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'review-input-fixture');
    mkdirSync(dir, { recursive: true });
    const diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n' + '+x'.repeat(20500) + '\n';
    writeFileSync(join(dir, 'diff'), diff);
    writeFileSync(join(dir, 'context'), 'c'.repeat(314000));
    const prompts: string[] = [];
    const input = { phaseIntent: 'Review changes', prDiff: readFileSync(join(dir, 'diff'), 'utf8'), inputCapBytes: 200000,
      reviewerContext: [{ label: 'src/a.ts', body: readFileSync(join(dir, 'context'), 'utf8') }] };
    const reviewed = await reviewPullRequest(input, async prompt => { prompts.push(prompt); return 'VERDICT: PASS'; });
    const event = reviewed.reviewed === true && reviewed.contextBudget?.truncated === true && prompts.length === 1
      && prompts.every(p => Buffer.byteLength(p) <= 200000 && p.includes(diff) && p.includes('Reviewer context is incomplete'));
    const multiplePrompts: string[] = [];
    const multiple = await reviewPullRequest({ ...input, reviewerContext: [...input.reviewerContext,
      { label: 'src/a.ts', body: 'd'.repeat(314000) }] }, async prompt => {
      multiplePrompts.push(prompt); return 'VERDICT: PASS';
    });
    const multipleFits = multiple.reviewed === true && multiple.contextBudget?.truncated === true
      && multiplePrompts.length === 1 && multiplePrompts[0]!.includes(diff) && Buffer.byteLength(multiplePrompts[0]!) <= 200000;
    let calls = 0;
    const retry = await reviewPullRequest({ phaseIntent: 'Review', prDiff: '+x', inputCapBytes: 200000 }, async () =>
      ++calls === 1 ? 'VERDICT: FAIL\nMUST-FIX:\n- The review input was truncated.' : 'VERDICT: PASS');
    const core = calls === 2 && retry.reviewed === true && retry.verdict === 'pass';
    calls = 0;
    const finding = await reviewPullRequest({ phaseIntent: 'Review', prDiff: '+x', inputCapBytes: 200000 }, async () => {
      calls++;
      return 'VERDICT: FAIL\nMUST-FIX:\n- The review input was truncated.\n- src/a.ts: the return value is wrong.';
    });
    const large = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n' + '+line of code\n'.repeat(20000);
    const chunks: string[] = [];
    const split = await reviewPullRequest({ phaseIntent: 'Review', prDiff: large, inputCapBytes: 200000,
      reviewerContext: [{ label: 'a', body: '한'.repeat(120000) }, { label: 'a', body: '글'.repeat(120000) }] }, async prompt => {
      chunks.push(prompt); return 'VERDICT: PASS';
    });
    const unicodeDiff = 'diff --git a/a b/a\n--- a/a\n+++ b/a\n' + '+한'.repeat(30000) + '\n';
    const unicodeTurns: string[] = [];
    const unicodeReview = await reviewPullRequest({ phaseIntent: 'Review', prDiff: unicodeDiff, inputCapBytes: 60000 }, async prompt => {
      unicodeTurns.push(prompt); return 'VERDICT: PASS';
    });
    const unicodeFits = unicodeReview.reviewed === true && unicodeTurns.length > 1
      && unicodeTurns.every(p => Buffer.byteLength(p) <= 60000)
      && unicodeTurns.map(p => p.split('## PR diff\n')[1] ?? '').join('') === unicodeDiff;
    const edges = multipleFits && unicodeFits && reviewInputCap(undefined, 'gpt-4o') === 200000 && calls === 1 && finding.verdict === 'fail' && finding.mustFix.includes('src/a.ts: the return value is wrong.')
      && split.reviewed === true && split.diffBudget?.truncated === false && chunks.length > 1
      && chunks.every(p => Buffer.byteLength(p) <= 200000)
      && chunks.map(p => p.split('## PR diff\n')[1] ?? '').join('') === large;
    ctx.recorder.event('review-input-contract', { core, edges, event, turns: chunks.length });
    return core && edges && event ? { ok: true } : { ok: false, diff: `core=${core} edges=${edges} event=${event}` };
  },
}];
