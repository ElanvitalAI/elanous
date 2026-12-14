import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, loadSpotPolicy, runSpotNode, saveFleet, type SpotDeps, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'SPOT-IDLE-GUARD-DESK-AWARE',
  title: 'Desk work and leases govern spot expansion idleness',
  async run(ctx) {
    const root = join(ctx.universeRoot, 'spot');
    const now = new Date('2026-12-13T08:17:00Z');
    const policy = loadSpotPolicy();
    const workers = ['236a593c', 'spot-b'].map(host => ({ host, offerId: 'offer', provider: 'aws', market: 'spot', region: 'r', zone: 'z', type: 'r8g.2xlarge', instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.213, state: 'ready', launchedAt: '2026-12-13T07:00:00Z', stateAt: '2026-12-13T07:00:00Z' }) as SpotWorker);
    const d = { root, now, policy, res: () => ({ status: 0, stdout: '0.02 0 0\n1\n', stderr: '' }), leases: () => [],
      deskRunning: () => ({ '236a593c': 3, 'spot-b': 3 }), placedBatches: () => ({}), worldHosts: () => null,
      deskRows: () => [{ type: 'request', id: 'req', at: now.toISOString(), kind: 'scale-up', lane: 'test', slots: 4, reason: { queued: 203, room: 0 }, ttlMin: 30, expiresAt: '2026-12-13T08:47:00Z' }],
      rosterSampleMin: () => 5, runRateUsd: () => 0, facts: { register: () => undefined, retire: () => undefined } } as unknown as SpotDeps;
    saveFleet(d, { ...emptyFleet(), workers });
    await runSpotNode('facts', d);
    // Replay the observed persisted low-load samples at the guard boundary; keep real desk demand and jobs from facts.
    const factsPath = join(root, 'spot-workers/facts.json');
    const facts = JSON.parse(readFileSync(factsPath, 'utf8'));
    facts.load = { '236a593c': 0.02, 'spot-b': 0.02 };
    writeFileSync(factsPath, JSON.stringify(facts));
    await runSpotNode('guard', d);
    const candidates = JSON.parse(readFileSync(join(root, 'spot-workers/candidates.json'), 'utf8')).candidates;
    const observed = { desk: facts.desk, demand: facts.demand?.desk?.workers > 0, launch: candidates.find((c: { action: string }) => c.action === 'launch')?.allowed };
    const expected = { desk: { '236a593c': 3, 'spot-b': 3 }, demand: true, launch: true };
    ctx.recorder.event('spot-desk-guard', observed);
    return JSON.stringify(observed) === JSON.stringify(expected) ? { ok: true } : { ok: false, diff: `expected ${JSON.stringify(expected)}, got ${JSON.stringify(observed)}` };
  },
}];
