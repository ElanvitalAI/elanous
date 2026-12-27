// Partial evidence: the shipped review-loop policy makes a newly opened, non-draft PR eligible without a GREEN receipt.
// This scene does not claim a reviewer was started or that checks ran.
import { parse } from 'yaml';
import { openUnreviewedWaits } from '../../../kit/review-loop/waits.js';
import { legacyPullPolicy } from '../../../kit/work-pull/index.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'REVIEW-STARTS-WITH-THE-CHECK',
  title: 'Open PR heads enter review selection without waiting for checks',
  async run(ctx) {
    const card = parse(ctx.readProduct('graphs/loop-agents/review-loop/goal.yaml'));
    const policies = card.policies;
    const now = Date.parse('2026-12-25T06:01:00Z');
    const prs = [
      { number: 11, headRefOid: 'a'.repeat(40), state: 'OPEN', isDraft: false, createdAt: '2026-12-25T06:00:00Z', files: [{ path: 'src/example.ts' }] },
      { number: 12, headRefOid: 'b'.repeat(40), state: 'OPEN', isDraft: true, createdAt: '2026-12-25T06:00:00Z', files: [] },
      { number: 13, headRefOid: 'c'.repeat(40), state: 'CLOSED', isDraft: false, createdAt: '2026-12-25T06:00:00Z', files: [] },
    ];
    const waits = openUnreviewedWaits(prs, [], legacyPullPolicy(), undefined, {
      nowMs: now, afterMin: policies.open_unreviewed_after_min, max: policies.open_unreviewed_max,
      skip: () => false, tried: () => false, first: () => false,
    });
    ctx.recorder.event('eligible-without-receipt', { waits });
    if (waits.length !== 1 || waits[0]?.pr !== 11 || waits[0]?.head !== 'a'.repeat(40) || waits[0]?.noReceipt !== true)
      return simWorldFailure('new open head was not the sole review candidate within one minute', 'new open head was not the sole review candidate within one minute');
    return { ok: true };
  },
}];
