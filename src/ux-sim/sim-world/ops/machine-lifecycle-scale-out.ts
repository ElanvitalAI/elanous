// Exercise the shipped spot-workers facts tick and machine lifecycle with synthetic cloud doors.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scene } from '../supervisors/GOAL-MACHINE-LIFECYCLE-SCALE-OUT-PROOF.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'MACHINE-LIFECYCLE-SCALE-OUT',
  title: 'Guardian scales fixed machines for unmet ready-room demand',
  async run(ctx) {
    const calls = await scene(ctx.universeRoot);
    const outcomes = (id: string) => readFileSync(join(ctx.universeRoot, id, 'machine-lifecycle/ledger.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line)).filter(row => row.step === 'decide').map(row => row.outcome);
    const measured = { gate: calls.gate, shard: calls.shard, room: calls.room, budget: calls.budget,
      gateDecisions: outcomes('gate'), shardDecisions: outcomes('shard'), roomDecisions: outcomes('room'), budgetDecisions: outcomes('budget') };
    ctx.recorder.event('machine.lifecycle.scale-out', measured);
    const ok = JSON.stringify(measured) === JSON.stringify({
      gate: ['provision gate', 'join', 'verify', 'live'],
      shard: ['provision test-shard', 'join', 'verify', 'live'],
      room: [], budget: ['monthly budget'],
      gateDecisions: ['scale-out'], shardDecisions: ['scale-out'], roomDecisions: ['keep'], budgetDecisions: ['keep', 'keep'],
    });
    return ok ? { ok: true } : { ok: false, diff: JSON.stringify(measured) };
  },
}];
