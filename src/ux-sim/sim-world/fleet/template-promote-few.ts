import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runArgVariantAb } from '../../../graph-runner/arg-variant-ab.js';
import { setupWorld } from '../supervisors/GOAL-M5-ARG-AB-GRAPH-VARIANT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'TEMPLATE-PROMOTE-FEW',
  title: 'An A/B run with too few samples cannot promote',
  async run(ctx) {
    const { target, effect } = setupWorld(ctx.universeRoot, ctx.seed);
    const policyPath = join(ctx.universeRoot, 'ab-policy.yaml');
    writeFileSync(policyPath, 'ab:\n  min_trials: 5\n  max_trials: 5\n  tie_band: 0.1\n  min_throughput_ratio: 1.1\n  trial_timeout_ms: 60000\n');
    let calls = 0;
    const { receipt } = await runArgVariantAb({ root: ctx.universeRoot, targetGraphPath: target, edits: [effect], trials: [1, 2, 3, 4], policyPath,
      createTrialHandlers: () => { calls++; return { handlers: {}, readThroughput: () => 1 }; } });
    assert.equal(receipt.verdict, 'invalid');
    assert.equal(receipt.promote, false);
    assert.equal(receipt.promotionPr, undefined);
    assert.equal(receipt.rationale, 'Trials must be 5..5 unique positive integers');
    assert.equal(calls, 0);
    ctx.recorder.event('arg.variant.ab', { verdict: receipt.verdict });
    return { ok: true };
  },
}];
