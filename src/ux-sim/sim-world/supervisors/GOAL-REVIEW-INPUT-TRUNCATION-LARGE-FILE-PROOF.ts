import { buildReviewPrompt, reviewPullRequest } from '../../../agent-substrate/pr-reviewer.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REVIEW-INPUT-TRUNCATION-LARGE-FILE-PROOF',
  title: 'Large source preserves the repair and its enclosing proof in the first review turn',
  async run(ctx) {
    const label = 'apps/desktop/src/first-run-win-native.ts';
    const pad = '// irrelevant context\n'.repeat(2000 + ctx.seed % 10);
    const bindingOnly = ctx.seed % 2 === 0;
    const fn = bindingOnly ? [
      'export const handler =',
      '  () => {',
      '    const proof = "visible";',
      '    return proof;',
      '  }',
    ].join('\n') : [
      'export function install() {',
      '  const proof = "visible } even with braces";',
      '  const repair = true;',
      '  return repair && proof;',
      '}',
    ].join('\n');
    const body = pad + fn + '\n' + pad;
    const line = pad.split('\n').length + (bindingOnly ? 0 : 2);
    const prDiff = [
      `diff --git a/${label} b/${label}`,
      ...(bindingOnly ? [
        `@@ -${line} +${line} @@`, '-export const previous =', '+export const handler =',
      ] : [
        `@@ -${line} +${line} @@`, '-  const repair = false;', '+  const repair = true;',
        `@@ -${line + 1} +${line + 1} @@`, '-  return proof;', '+  return repair && proof;',
      ]), '',
    ].join('\n');
    const phaseIntent = 'Verify the repair and its proof';
    const cap = 60000;
    const prompts: string[] = [];
    const capture = async (prompt: string) => {
      prompts.push(prompt);
      return 'VERDICT: PASS';
    };
    const review = await reviewPullRequest({ phaseIntent, prDiff, deltaReview: ctx.seed % 2 === 1,
      reviewerContext: [{ label, body }], inputCapBytes: cap }, capture);
    const warned = (p: string) => p.includes('Source truncated') && p.includes('under REQUIREMENTS:')
      && p.includes('consider splitting this large file');
    const slices = prompts.map(p => p.split(`### ${label}\n`)[1]?.split('\n## PR diff')[0] ?? '');
    const intact = prompts[0]?.includes(fn) && prompts.join('').split(fn).length === 2;
    const lossless = slices.every(Boolean) && (slices.join('') === body || slices.reverse().join('') === body);
    ctx.recorder.event('source-turns', { turns: prompts.length, intact, lossless });
    if (!review.reviewed || prompts.length < 2 || !intact || !lossless
      || prompts.some(p => !warned(p) || !p.includes(prDiff) || Buffer.byteLength(p) > cap))
      return { ok: false, diff: `turns=${prompts.length} intact=${intact} lossless=${lossless}` };

    const direct = buildReviewPrompt({ phaseIntent, prDiff, reviewerContext: [{ label, body }] });
    if (!direct.includes(fn) || !warned(direct) || direct.includes(pad))
      return { ok: false, diff: 'Direct review context lost the changed function' };

    prompts.length = 0;
    const excerpt = await reviewPullRequest({ phaseIntent, prDiff: prDiff + '+// padding\n'.repeat(7000),
      readReferencedFile: path => path === label ? { kind: 'ok', contents: body } : { kind: 'missing' } }, capture);
    const supplement = prompts[0]?.split('## Repository file context').at(1) ?? '';
    // Keep the full binding or multi-hunk function exactly once.
    const once = supplement.split(fn).length === 2;
    ctx.recorder.event('bounded-source', { once, warned: warned(supplement) });
    return excerpt.reviewed && once && warned(supplement) && !supplement.includes(pad)
      ? { ok: true } : { ok: false, diff: 'Missing, duplicate or unmarked changed function in file excerpt' };
  },
}];
