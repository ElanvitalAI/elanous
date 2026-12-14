// Exercise the shipped write node with more routed goals than its per-tick budget.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeWrite, readLedger, type ConductorDeps, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'CONDUCTOR-WRITE-BUDGET', title: 'Fleet conductor write budget under excess demand',
  async run(ctx) {
    const dir = join(ctx.universeRoot, 'conductor-write-budget');
    mkdirSync(dir, { recursive: true });
    const goals = Object.fromEntries(Array.from({ length: 60 }, (_, i) => {
      const id = `GOAL-${String(i).padStart(2, '0')}`;
      return [id, { id, version: '0.4.9', kind: 'implement', world: 'ops', priority: i === 59 ? 'P0' : 'P1',
        title: 'Synthetic task', done: 'Task complete', route: 'goal', why: 'test', status: 'routed', attempts: 0,
        at: `2026-01-01T00:00:${String(i).padStart(2, '0')}.000Z`, triedHosts: [] }];
    }));
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
    let calls = 0; let active = 0; let peak = 0;
    const ports = { brain: async () => {
      calls++; active++; peak = Math.max(peak, active);
      await Promise.resolve(); active--; return 'Complete the synthetic task.';
    } } as unknown as ConductorPorts;
    const deps: ConductorDeps = { dir, runId: 'sim', now: new Date('2026-01-01T01:00:00Z'), policy: loadFleetConductorPolicy(), ports };
    const counts: number[] = []; const remaining: number[] = []; let priorityFirst = false;
    for (let tick = 0; tick < 3; tick++) {
      const before = calls;
      await nodeWrite({ ...deps, runId: `sim-${tick}` });
      counts.push(calls - before);
      const ledger = readLedger({ dir });
      remaining.push(Object.values(ledger.goals).filter(g => g.status === 'routed').length);
      if (tick === 0) priorityFirst = ledger.goals['GOAL-59']?.status === 'written' && ledger.goals['GOAL-23']?.status === 'routed';
    }
    const ok = counts.join(',') === '24,24,12' && remaining.join(',') === '36,12,0' && peak <= 6 && peak > 0 && priorityFirst;
    ctx.recorder.event('conductor.write-budget', { ok, counts, remaining, peak, priorityFirst });
    return ok ? { ok: true } : { ok: false, reason: 'write budget mismatch', diff: JSON.stringify({ counts, remaining, peak, priorityFirst }) };
  },
}];
