import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runArgVariantAb } from '../../../graph-runner/arg-variant-ab.js';
import { setupWorld } from '../supervisors/GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEMPLATE-PROMOTE-REGRESSED',
  title: 'A candidate that fails a passing baseline loses',
  async run(ctx) {
    const { target, effect } = setupWorld(ctx.universeRoot, ctx.seed);
    const { receipt } = await runArgVariantAb({ root: ctx.universeRoot, targetGraphPath: target, edits: [effect], trials: [1, 2],
      createTrialHandlers: ({ side, seed }) => ({ handlers: {
        dispatch: () => ({ ok: true, outcome: 'ok' }),
        slow: () => ({ ok: true, outcome: 'ok' }),
        batch: () => side === 'b' && seed === 1 ? { ok: false, outcome: 'fail' } : { ok: true, outcome: 'ok' },
      }, readThroughput: () => side === 'b' ? 10 : 1 }) });
    assert.equal(receipt.verdict, 'b-regressed');
    assert.equal(receipt.promote, false);
    assert.deepEqual(receipt.comparison.bNewFailures, [1]);
    assert.equal(receipt.rationale, 'Candidate variant B failed a trial that baseline A passed');
    ctx.recorder.event('arg.variant.ab', { verdict: receipt.verdict, path: join('graph-supervisors', 'variant-ab') });
    return { ok: true };
  },
}];
