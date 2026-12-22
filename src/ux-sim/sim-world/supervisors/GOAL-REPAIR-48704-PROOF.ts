import { strict as assert } from 'node:assert';
import { canaryLedger } from '../../../worker/fleet-canary-ledger.js';
import type { SimWorldScenario } from '../types.js';
import { simWorldScenarios as delay } from './GOAL-FLEET-CANARY-OBSERVE-DELAY-SCENE-PROOF.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-REPAIR-48704-PROOF', title: 'Late harvest and both gate observations survive ledger reopen',
  async run(ctx) {
    const outcome = await delay[0]!.run(ctx);
    if (!outcome.ok) return outcome;
    const db = canaryLedger(ctx.universeRoot);
    try {
      const install = db.query('SELECT installSha, fact FROM installs').get() as { installSha: string; fact: string };
      assert.equal(install.fact, 'fleet-canary-open');
      const observations = db.query("SELECT row FROM chain WHERE run IN ('tick-2', 'tick-3') ORDER BY run").all() as { row: string }[];
      assert.deepEqual(observations.map(({ row }) => {
        const { sha, fact } = JSON.parse(row);
        return [sha, fact];
      }), [[install.installSha, 'fleet-canary-pending'], [install.installSha, 'fleet-canary-open']]);
      return outcome;
    } finally { db.close(); }
  },
}];
