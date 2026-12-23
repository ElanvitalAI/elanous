import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { simWorldScenarios as costs } from '../supervisors/union-cost-receipt.js';
import { simWorldScenarios as scale } from '../elan-organ/union-scale-out.js';
import { simWorldScenarios as autopsy } from '../supervisors/GOAL-M5-FANOUT-PARTIAL-AUTOPSY-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'M5-UNION-COST-RECEIPT',
  title: 'Union subscription pacing receipt and recovery',
  async run(ctx) {
    const ids = [
      'GOAL-M5-UNION-COST-RECEIPT-PROOF',
      'M5-UNION-SCALE-OUT-PACK',
      'M5-UNION-HOST-LOSS',
      'M5-UNION-SPOT',
      'M5-UNION-PARTIAL',
      'M5-UNION-LESSON',
      'GOAL-M5-FANOUT-PARTIAL-AUTOPSY-PROOF',
    ];
    const available = [...costs, ...scale, ...autopsy];
    for (const id of ids) {
      const scene = available.find(item => item.id === id);
      assert.ok(scene, `Missing real-path case ${id}`);
      const result = await scene.run({ ...ctx, universeRoot: join(ctx.universeRoot, id) });
      assert.equal(result.ok, true, `${id}: ${JSON.stringify(result)}`);
      if (id === 'GOAL-M5-UNION-COST-RECEIPT-PROOF') {
        const lines = readFileSync(join(ctx.universeRoot, id, 'PROOF', 'union-receipts.jsonl'), 'utf8').trim().split('\n');
        assert.equal(lines.length, 1);
        const receipt = JSON.parse(lines[0]!);
        assert.equal(receipt.members.length, 5);
        assert.equal(receipt.hosts, 2);
        assert.equal(receipt.cost.subscriptionMinutesPerWallHour, 300);
      }
    }
    return { ok: true };
  },
}];
