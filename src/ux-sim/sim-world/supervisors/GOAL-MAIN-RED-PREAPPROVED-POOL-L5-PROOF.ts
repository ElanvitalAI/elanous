import { preapprovedPool, runNeedsResApproval } from '../../../seat/resource-preapproval.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-MAIN-RED-PREAPPROVED-POOL-L5-PROOF',
  title: 'Absent RES ledger uses local test census, empty ledger denies',
  async run(ctx) {
    const expected = ['minim5', 'msb1', 'minih'];
    const absent = preapprovedPool(ctx.universeRoot, () => { throw new Error('absent'); });
    const empty = preapprovedPool(ctx.universeRoot, () => JSON.stringify({ hosts: [] }));
    ctx.recorder.step('absent-and-empty-ledger');
    if (JSON.stringify(absent.hosts) !== JSON.stringify(expected) || absent.source !== 'code-default') return { ok: false, diff: 'absent ledger did not use local test census' };
    for (const host of expected) {
      if (runNeedsResApproval({ host, universe: 'test', readOnly: true }, absent).needsResApproval ||
          !runNeedsResApproval({ host, universe: 'prod', readOnly: true }, absent).needsResApproval ||
          !runNeedsResApproval({ host, universe: 'test', readOnly: false }, absent).needsResApproval ||
          !runNeedsResApproval({ host, universe: 'test', readOnly: true }, empty).needsResApproval) return { ok: false, diff: 'approval boundary failed' };
    }
    return { ok: true };
  },
}];
