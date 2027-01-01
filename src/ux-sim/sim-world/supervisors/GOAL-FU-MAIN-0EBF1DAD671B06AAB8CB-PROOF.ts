import { isDeepStrictEqual } from 'node:util';
import { simWorldFailure, type SimWorldScenario } from '../types.js';
import { simWorldScenarios as triageScenarios } from './yellow-with-merged-pr-triage.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-FU-MAIN-0EBF1DAD671B06AAB8CB-PROOF',
  title: 'Fresh and cached review refusals wait for the judge while missing scenes stay hand work',
  async run(ctx) {
    const ticks: unknown[] = [];
    const result = await triageScenarios[0]!.run({
      ...ctx,
      recorder: {
        ...ctx.recorder,
        event(kind, data) {
          if (kind === 'yellow-merged-triage') ticks.push(data);
          ctx.recorder.event(kind, data);
        },
      },
    });
    if (!result.ok) return result;
    const cells = [
      ['REVIEW-WAIT-CELL', 'review-wait', 'jud', 'JUD', 'awaiting-judge', 'awaiting-judge'],
      ['ABSENT-SCENE', 'sign-refused', 'evidence', 'evidence', null, 'awaiting-judge'],
      ['UNREGISTERED', 'sign-refused', 'evidence', 'evidence', null, 'awaiting-judge'],
      ['EVIDENCE-CELL', 'sign-refused', 'evidence', 'evidence', null, 'awaiting-judge'],
      ['MISSING-CELL', 'missing', 'evidence', 'evidence', null, 'awaiting-judge'],
    ];
    const expected = [null, 1, null, 1].map(carried => ({ carried, wait: 'review', stale: false, signable: 'butler', cells }));
    ctx.recorder.event('fu-main-review-refusals', { ticks });
    return isDeepStrictEqual(ticks, expected)
      ? { ok: true }
      : simWorldFailure('Fresh and cached refusal outcomes differ from the contract', JSON.stringify({ ticks, expected }));
  },
}];
