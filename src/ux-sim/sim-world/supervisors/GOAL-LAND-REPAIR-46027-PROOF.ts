import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CapRow } from '../../../kit/gate-desk/capacity.js';
import { emptyFleet, runSpotNode, saveFleet, type SpotFacts, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

const title = '08:17Z replay launches one spot with 218 queued desk jobs';
const run: SimWorldScenario['run'] = async ({ universeRoot, recorder }) => {
  const world = spotWorld(universeRoot);
  const now = new Date('2026-12-13T08:17:00Z');
  const at = now.toISOString();
  const queued = 218;
  const deps = world.deps();
  deps.now = now;
  deps.deskJobs = () => Array.from({ length: queued }, () => ({ status: 'queued', updatedAt: at }));
  deps.newWorkHold = () => null;
  const slots = deps.policy.demand.slotsPerWorker;
  // The lane asked before and its lease pool had nothing: that is what makes the pressure «sustained».
  const earlier = { v: 1, type: 'request', id: 'earlier', at: '2026-12-13T08:07:00Z', by: 'sim', why: '08:07Z desk backlog replay', kind: 'scale-up', lane: 'test-run', slots,
    reason: { queued, oldestAgeMin: 0, estMin: 0, targetMin: 0, running: 0, room: 0, needSlots: slots }, ttlMin: 10, expiresAt: at } as const;
  const deskRows: CapRow[] = [earlier, { v: 1, type: 'response', id: 'earlier-answer', at: '2026-12-13T08:08:00Z', by: 'GUARDIAN', why: 'no lease could be given',
    requestId: 'earlier', requestKind: 'scale-up', lane: 'test-run', decision: 'refused', grantedSlots: 0, hosts: [], leaseIds: [], costEstKrw: 0 } as CapRow, {
    v: 1, type: 'request', id: 'request', at, by: 'sim', why: '08:17Z desk backlog replay',
    kind: 'scale-up', lane: 'test-run', slots,
    reason: { queued, oldestAgeMin: 0, estMin: 0, targetMin: 0, running: 0, room: 0, needSlots: slots },
    ttlMin: 30, expiresAt: '2026-12-13T08:47:00Z',
  }];
  deps.deskRows = () => deskRows;
  const workers = ['host-a', 'host-b'].map((host): SpotWorker => {
    world.load[host] = 0.02 * 8; // Fake SSH reports eight CPUs and raw load.
    return {
      host, offerId: 'existing', provider: 'aws', market: 'spot', region: 'r', zone: 'z',
      type: 'r8g.2xlarge', instanceId: null, publicIp: null, tailnetIp: null, hourlyUsd: 0.2,
      state: 'ready', launchedAt: '2026-12-13T07:00:00Z', stateAt: '2026-12-13T07:00:00Z',
      lastBusyAt: new Date(now.getTime() - deps.policy.fleet.idleMin * 60_000).toISOString(),
      lastDeskObservationAt: new Date(now.getTime() - deps.policy.launchWhen.maxFactAgeMin * 60_000).toISOString(),
    };
  });
  try {
    saveFleet(deps, { ...emptyFleet(), workers });
    await runSpotNode('facts', deps);
    const facts = JSON.parse(readFileSync(join(deps.root, 'spot-workers/facts.json'), 'utf8')) as SpotFacts;
    if (facts.deskQueued !== 218 || facts.load['host-a'] !== 0.02 || facts.load['host-b'] !== 0.02) {
      return { ok: false, diff: `expected 218 queued and two 0.02 load/CPU samples, got ${JSON.stringify({ queued: facts.deskQueued, load: facts.load })}` };
    }
    await runSpotNode('guard', deps);
    const { outcome, why } = await runSpotNode('launch', deps);
    const launches = world.calls.filter(call => call.startsWith('launch:')).length;
    recorder.event('spot-expansion', { at, queued, workers: workers.length, outcome, launches });
    return outcome === 'ok' && launches === 1
      ? { ok: true }
      : { ok: false, diff: `expected ok with 1 actuator call, got ${outcome} with ${launches} (${why ?? 'no reason'})` };
  } finally {
    world.restoreEnv();
  }
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  { id: 'GOAL-LAND-REPAIR-46027-PROOF', title, run },
  { id: 'GOAL-SPOT-IDLE-GUARD-DESK-AWARE-PROOF', title, run },
];
