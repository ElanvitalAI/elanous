import { join } from 'node:path';
import { runDeltaMergeFixture } from './review-delta-invalid-after-merge.js';
import { simWorldFailure, type SimWorldScenario, type SimWorldScenarioContext, type SimWorldScenarioOutcome } from '../types.js';

const extra = 'DELTA-FINDING 6: OPEN | six.ts:6';
const fixed = ['DELTA-FINDING 1: FIXED', 'DELTA-FINDING 2: FIXED', 'DELTA-FINDING 3: FIXED', 'DELTA-FINDING 4: FIXED', 'DELTA-FINDING 5: FIXED', extra];

async function failure(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  const observed = await runDeltaMergeFixture(join(ctx.universeRoot, `failure-${ctx.seed}-${ctx.engine}`),
    { merge: false, overBudget: false, acp: true, rows: [extra] });
  if (observed.failed !== 1 || observed.result?.reviewed !== false || observed.result.verdict !== null
    || observed.result.reviewErrorCode !== 'acp-review-failed' || observed.result.deltaOutcome !== 'refused'
    || observed.result.deltaAssessmentInvalid !== 1)
    return simWorldFailure('ACP failure receipt lost invalid count', JSON.stringify(observed.result));
  return { ok: true };
}

async function edges(ctx: SimWorldScenarioContext): Promise<SimWorldScenarioOutcome> {
  for (const acp of [true, false]) {
    const observed = await runDeltaMergeFixture(join(ctx.universeRoot, `success-${acp}-${ctx.seed}-${ctx.engine}`),
      { merge: false, overBudget: false, acp, rows: fixed });
    if (observed.failed !== 0 || observed.result?.reviewed !== true || observed.result.verdict !== 'pass'
      || observed.result.deltaOutcome !== 'reviewed' || observed.result.deltaAssessmentInvalid !== 1)
      return simWorldFailure('successful receipt changed', JSON.stringify(observed.result));
  }
  return { ok: true };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'REVIEW-DELTA-INVALID-RECEIPT-ACP-PATH', title: 'ACP failure retains invalid delta count', run: failure },
  { id: 'REVIEW-DELTA-INVALID-RECEIPT-ACP-PATH-EDGES', title: 'ACP and API success receipts remain unchanged', run: edges },
  { id: 'REVIEW-DELTA-INVALID-RECEIPT-ACP-PATH-EVENT', title: 'Out of scope delta finding and ACP failure', run: failure },
];
