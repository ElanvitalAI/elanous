import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { nodeFacts, nodeGuard, nodeLaunch } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SpotWorker } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'BUSY-SPOTS-DO-NOT-COUNT-AS-NEW-SEATS',
  title: 'Busy spots are in addition to free relay seats',
  async run(ctx) {
    const observations: Record<string, unknown>[] = [];
    for (const mode of ['full', 'no-seats', 'empty', 'budget'] as const) {
      const w = spotWorld(join(ctx.universeRoot, mode), { stageSlots: () => ({ stages: { impl: { queueDepth: mode === 'empty' ? 30 : 153 } } }), quotaAvailable: () => 8, relayRoom: async () => ({ slots: mode === 'no-seats' ? 0 : 49 }) });
      try {
        w.setPressure(false);
        const d = w.deps();
        // A cheap, long-lived real fleet record; only cloud and host observations are fake.
        const at = d.now.toISOString();
        const workers: SpotWorker[] = Array.from({ length: 18 }, (_, i) => ({ host: `seed-${ctx.seed}-${i}`, offerId: d.policy.offers[0]!.id, provider: d.policy.offers[0]!.provider, market: 'spot', region: 'sim', zone: 'sim', type: 'sim', instanceId: `i-${i}`, publicIp: null, tailnetIp: null, hourlyUsd: 0, state: 'ready', stage: 'impl', launchedAt: at, stateAt: at, readyAt: at }));
        mkdirSync(join(w.root, 'spot-workers'), { recursive: true });
        writeFileSync(join(w.root, 'spot-workers/fleet.json'), JSON.stringify({ workers, preemptions: [], lastLaunchAt: null }));
        const hostRows = workers.map((x, i) => ({ host: x.host, ok: true, why: '', capacity: 3, active: mode === 'empty' && i < 10 ? 0 : 3 }));
        d.brainHosts = () => hostRows;
        d.placedBatches = () => Object.fromEntries(hostRows.map(h => [h.host, h.active]));
        if (mode === 'budget') d.policy.budget.stageDailyCapUsd = 0;
        await nodeFacts(d); nodeGuard(d); await nodeLaunch(d);
        const facts = JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8'));
        const plan = facts.demand.plan.find((r: { stage: string }) => r.stage === 'impl');
        const candidates = JSON.parse(readFileSync(join(w.root, 'spot-workers/candidates.json'), 'utf8')).candidates;
        const launches = w.calls.filter(c => c.startsWith('launch:')).length;
        const row = { mode, plan, launches, candidates }; observations.push(row);
        const expected = mode === 'empty' ? 18 : mode === 'no-seats' ? 18 : 35;
        if (plan.workers !== expected || (mode === 'full' ? launches !== 1 : launches !== 0) || (mode === 'budget' && !plan.reason.toLowerCase().includes('budget')))
          return { ok: false, diff: JSON.stringify(row) };
        // Re-observe a changed relay answer on the next clock tick.
        if (mode === 'full') {
          w.tick(1); const next = { ...d, now: w.now, relayRoom: async () => ({ slots: 0 }) };
          await nodeFacts(next);
          const updated = JSON.parse(readFileSync(join(w.root, 'spot-workers/facts.json'), 'utf8')).demand.plan.find((r: { stage: string }) => r.stage === 'impl');
          if (updated.servable !== 0) return { ok: false, diff: `stale relay: ${JSON.stringify(updated)}` };
        }
      } finally { w.restoreEnv(); }
    }
    ctx.recorder.event('spot.busy-observations', { observations });
    return { ok: true };
  },
}];
