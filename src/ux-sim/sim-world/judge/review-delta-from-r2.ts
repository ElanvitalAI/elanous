import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assessDeltaReview, selectSavedReviewForDelta } from '../../../agent-substrate/self-review-cli.js';
import { simWorldScenarios as supervisorProof } from '../supervisors/review-delta-from-r2.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-DELTA-FROM-R2',
  title: 'Saved reviews retain delta judgments across full diffs from round two',
  async run(ctx) {
    const proof = supervisorProof.find(s => s.id === 'GOAL-REVIEW-DELTA-FROM-R2-PROOF');
    if (!proof) return simWorldFailure('Missing supervisor replay for #45073');
    const replay = await proof.run(ctx);
    if (!replay.ok) return replay;

    // Also submit the repeat verbatim. The historical replay maps repeats to OPEN before assessment.
    const dir = join(ctx.universeRoot, 'review-results');
    mkdirSync(dir, { recursive: true });
    const prior = 'Queue drops the pending row on retry';
    writeFileSync(join(dir, 'pr-45073-aaaaaaaaaaaa.json'), JSON.stringify({
      pr: '45073', headCommit: 'a'.repeat(40), reviewed: true, verdict: 'fail',
      mustFix: [prior], reviewInputChars: 3000, reviewDurationMs: 3000,
    }));
    const saved = selectSavedReviewForDelta('45073', undefined, ctx.universeRoot);
    if ('error' in saved) return simWorldFailure(saved.error);
    for (const prefix of ['', '[NEW-SAFETY] ']) {
      const result = assessDeltaReview({
        verdict: 'fail', shouldFix: [], requirements: ['DELTA-FINDING 1: OPEN | queue.ts:42 still drops the row'],
        mustFix: [prior, prefix + 'Logger exposes session tokens'],
      }, saved.review, true);
      if (!result.valid || result.deltaFindings.length !== 1 || result.deltaFindings[0]?.status !== 'open'
        || result.excludedNewFindings !== 1 || result.mustFix.length !== 2
        || result.mustFix[1] !== 'Logger exposes session tokens') {
        return simWorldFailure(JSON.stringify(result), 'Expected one OPEN carry and one new safety finding');
      }
    }
    return { ok: true };
  },
}];
