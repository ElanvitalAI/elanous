import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { enqueueUndoMeasurement } from '../../../kit/undo-records/measurement-goal.js';
import { loadFleetConductorPolicy, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { nodeShipRound } from '../../../kit/fleet-conductor/ship-round.js';
import { goalHeading } from '../../../worker/goal-heading.js';
import { simWorldFailure, type SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-CASE-REPAIR-5D09CDAA-23265-1-PROOF', title: 'Undo measurement goals ship with a safe title',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'undo');
    mkdirSync(root, { recursive: true });
    if (!enqueueUndoMeasurement(root, { cell: 'CELL', rows: ['C1'] })) return simWorldFailure('enqueue failed');
    const sent: string[] = [];
    let ticketBeforeShip = false;
    const ports = { shipToHq: ({ title, goalId, branch }: { title: string; goalId: string; branch: string }) => {
      const stored = readLedger(d).goals[goalId];
      ticketBeforeShip = Boolean(stored?.ship?.ticket?.id) && stored?.ship?.branch === branch;
      sent.push(title);
      return { ok: true, pr: 101, head: 'a'.repeat(40) };
    } } as unknown as ConductorPorts;
    const dir = join(root, 'loop-agents', 'fleet-conductor');
    const d = { dir, now: new Date('2026-12-23T12:00:00Z'), policy: loadFleetConductorPolicy(), ports, runId: 'undo-proof' };
    const generated = readLedger(d).goals['ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-0EE01F4E20A796E9CBC65C2E'];
    if (!generated || generated.goal?.split('\n')[0] !== 'UNDO-MEASURE-0ee01f4e20a796e9cbc65c2e') return simWorldFailure('generated unit changed');
    if (goalHeading(generated.goal) !== 'Measure undo records for CELL') return simWorldFailure('generated heading missing');
    const unit = 'UNDO-MEASURE-0123456789abcdef01234567';
    const id = 'ELAN-JUDGE-UNDO-MEASURE-UNDO-MEASURE-0123456789ABCDEF01234567';
    const row = { id, external: true, version: '0.5.2', kind: 'implement', world: 'supervisors', priority: 'P0', title: unit, done: 'works', route: 'goal', why: '', status: 'ship', at: d.now.toISOString(), triedHosts: [], goal: `${unit}\nMeasure the missing undo records`, summary: 'finished', ship: { host: 'worker', branch: 'capsule/26df2812-c54', tries: 0 } };
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: row }, batches: {}, pregates: {} }));
    const result = await nodeShipRound(d);
    if (sent.join(',') !== 'UNDO-MEASURE-0123456789abcdef01234567') return simWorldFailure(`legacy shipment refused: ${JSON.stringify(result.shipped)}`);
    if (!ticketBeforeShip || result.shipped[id] !== '#101' || result.queued.join(',') !== '101') return simWorldFailure(`ticket or shipment missing: ${JSON.stringify(result)}`);
    for (const [goal, title] of [['arbitrary headingless goal', 'Board title'], [`${unit}\nMeasure the missing undo records`, 'none'], [`${unit}\nMeasure the missing undo records`, '  '], [`${unit}\nMeasure the missing undo records`, 'Bad\ntitle']]) {
      writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals: { [id]: { ...row, goal, title } }, batches: {}, pregates: {} }));
      const refused = await nodeShipRound(d);
      if (!refused.shipped[id]?.includes('Goal heading is missing') || sent.length !== 1) return simWorldFailure(`unsafe fallback accepted: ${JSON.stringify(refused.shipped)}`);
    }
    ctx.recorder.event('undo-heading.shipped', { title: sent[0] });
    return { ok: true };
  },
}];
