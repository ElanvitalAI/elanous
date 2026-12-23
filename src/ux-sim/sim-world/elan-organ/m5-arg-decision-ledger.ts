import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { argAdjustmentPolicy } from '../../../graph-runner/arg-node-adjustment.js';
import { runDecisionLedgerScene } from '../supervisors/GOAL-M5-ARG-DECISION-LEDGER-PROOF.js';
import { simWorldScenarios as loopGuard } from '../ops/m5-arg-loop-guard.js';
import { simWorldScenarios as budgetCard } from '../ops/m5-arg-budget-card.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-ARG-DECISION-LEDGER',
  title: 'Adjustment decision ledger and supervisor safeguards',
  async run(ctx) {
    try {
      assert.equal(argAdjustmentPolicy().verifyWindowMs, 20 * 60 * 1000);
      await runDecisionLedgerScene(ctx.seed);
      for (const scene of [loopGuard[0]!, budgetCard[0]!]) {
        const universeRoot = join(ctx.universeRoot, scene.id);
        mkdirSync(universeRoot, { recursive: true });
        const result = await scene.run({ ...ctx, universeRoot });
        assert.equal(result.ok, true, `${scene.id}: ${JSON.stringify(result)}`);
      }
      return { ok: true };
    } catch (error) {
      return simWorldFailure(String(error));
    }
  },
}];
