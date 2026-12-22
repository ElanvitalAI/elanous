import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { heteroUnionScenario } from '../elan-organ/hetero-union.js';
import { simWorldScenarios as union } from '../elan-organ/union-live.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-M5-UNION-SIM-TO-LIVE-LADDER-PROOF',
  title: 'Union evidence has three rungs without promoting synthetic receipts to live',
  async run(ctx) {
    const ledger = readFileSync(new URL('../../../../docs/evidence/M5-UNION-SIM-TO-LIVE-LADDER.md', import.meta.url), 'utf8');
    const rows = ledger.split('\n').filter(line => /^\| (Sim|Edge|Live) \|/.test(line));
    assert.deepEqual(rows.map(row => row.split('|')[1]!.trim()), ['Sim', 'Edge', 'Live']);
    assert.ok(rows[0]!.includes('elan-organ/hetero-union'));
    assert.ok(rows[1]!.includes('elan-organ/M5-UNION-LIVE-RUN-5X2'));
    assert.ok(rows[2]!.includes('Pending:'));
    assert.ok(rows[2]!.includes('SimKit receipts cannot satisfy this rung'));
    const stages = [heteroUnionScenario('union-ladder-composition'), union[0]!];
    for (const [index, scenario] of stages.entries()) {
      const universeRoot = join(ctx.universeRoot, index === 0 ? 'sim' : 'edge');
      mkdirSync(universeRoot, { recursive: true });
      const outcome = await scenario.run({ ...ctx, universeRoot });
      assert.equal(outcome.ok, true, JSON.stringify(outcome));
      ctx.recorder.event('union.ladder.rung', { rung: index === 0 ? 'sim' : 'edge', evidence: 'synthetic', outcome });
    }
    ctx.recorder.event('union.ladder.rung', { rung: 'live', status: 'pending', reason: 'No live receipt supplied' });
    return { ok: true };
  },
}];
