import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetBatchPolicy } from '../../../worker/fleet-batch.js';
import { loadFleetPoolPolicy } from '../../../worker/fleet-pool.js';
import { runLadderBatch } from '../fleet/capsule-isolation-ladder.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-LAND-REPAIR-50099-PROOF',
  title: 'Batch capacity and workspace decisions share cumulative constraints',
  async run(ctx) {
    const goal = { goal: 'Analyze the work item.', verb: 'research', isolationTags: ['size:small'] };
    const heavy = loadFleetPoolPolicy().bodies['in-process'].rssMb + loadFleetBatchPolicy().testPeakMb;
    const source = await runLadderBatch(join(ctx.universeRoot, 'source'), [goal], () => undefined, undefined, undefined,
      { isolationTags: ['verb:make'], files: ['src/shared.ts'] });
    const unknown = await runLadderBatch(join(ctx.universeRoot, 'unknown'), [goal], () => undefined, undefined, undefined,
      { security4: 'unknown' });
    const floorRoot = join(ctx.universeRoot, 'floor');
    const floor = await runLadderBatch(floorRoot, [{ ...goal, goal: 'Analyze the work item. [write artifact]', files: ['note'], isolationLevel: 'L2b' }], () => undefined);
    const ledger = readFileSync(join(floorRoot, 'state', 'capsule-workspace.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const observed = {
      sourceCost: source.result.plan.slots.perCapsuleMb, source: source.events,
      unknownCost: unknown.result.plan.slots.perCapsuleMb, unknown: unknown.rows.map(r => `${r.level}/${r.tag}`),
      refused: unknown.result.envelopes[0]?.state,
      floor: floor.events, ledger: ledger.map(r => `${r.level}/${r.tag}`), state: floor.result.envelopes[0]?.state,
    };
    ctx.recorder.event('isolation', observed);
    const ok = observed.sourceCost === heavy && observed.source.join() === 'L2b/path:src'
      && observed.unknownCost === heavy && observed.unknown.join() === 'L3/risk:security4' && observed.refused === 'refused'
      && observed.floor.join() === 'L2b/isolationLevel:L2b' && observed.ledger.join() === observed.floor.join() && observed.state === 'done';
    return ok ? { ok: true } : { ok: false, reason: 'batch isolation mismatch', diff: JSON.stringify(observed) };
  },
}];
