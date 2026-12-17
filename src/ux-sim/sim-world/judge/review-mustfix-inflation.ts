import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { assessDeltaReview, consolidateDeltaBase, selectSavedReviewForDelta } from '../../../agent-substrate/self-review-cli.js';
import { findingClaim } from '../../../kit/review-loop/inter-round.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-MUSTFIX-INFLATION',
  title: 'Delta reviews retain two open findings and add each new issue once',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'review-results');
    mkdirSync(dir, { recursive: true });
    const prior = [
      'Socket stays open after logout', 'Parser rejects UTC dates',
      'Worker retries forever', 'Sort reverses the queue',
      'Cache serves stale manifests', 'Runner ignores spawn errors',
    ];
    const fresh = 'Writer truncates Unicode titles';
    let mustFix = prior;
    for (const round of [2, 3]) {
      const headCommit = (round === 2 ? 'a' : 'b').repeat(40);
      writeFileSync(join(dir, `pr-45340-${headCommit.slice(0, 12)}.json`), JSON.stringify({
        pr: '45340', headCommit, reviewed: true, verdict: 'fail', mustFix,
        reviewInputChars: 3000, reviewDurationMs: 3000,
      }));
      const saved = selectSavedReviewForDelta('45340', headCommit, ctx.universeRoot);
      if ('error' in saved) return simWorldFailure(saved.error);
      // The reviewer repeats even the closed rows as new, and reports the new defect twice.
      const result = assessDeltaReview({
        verdict: 'fail', shouldFix: [],
        requirements: round === 2 ? [
          'DELTA-FINDING 1: FIXED', 'DELTA-FINDING 2: FIXED',
          'DELTA-FINDING 3: FIXED', 'DELTA-FINDING 4: FIXED',
          'DELTA-FINDING 5: OPEN | cache.ts:10', 'DELTA-FINDING 6: OPEN | runner.ts:20',
        ] : [
          'DELTA-FINDING 1: OPEN | cache.ts:11', 'DELTA-FINDING 2: OPEN | runner.ts:21',
          'DELTA-FINDING 3: OPEN | writer.ts:31',
        ],
        mustFix: [...(round === 2 ? prior : prior.slice(4)), fresh, fresh].map(text => `[NEW-CORRECTNESS] ${text}`),
      }, consolidateDeltaBase(saved.review, []), true);
      if (!result.valid) return simWorldFailure(result.reason);
      mustFix = result.mustFix;
      const claims = mustFix.map(findingClaim);
      ctx.recorder.event('delta-review', { round, claims, excluded: result.excludedNewFindings });
      if (claims.length !== 3 || claims[0] !== 'Cache serves stale manifests'
        || claims[1] !== 'Runner ignores spawn errors' || claims[2] !== 'Writer truncates Unicode titles') {
        return simWorldFailure('Expected two unresolved priors and one unique delta finding', JSON.stringify(result));
      }
    }
    return { ok: true };
  },
}];
