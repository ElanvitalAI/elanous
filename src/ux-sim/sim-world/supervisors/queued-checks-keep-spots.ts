import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emptyFleet, loadFleet, nodeFacts, nodeGuard, saveFleet, type SpotWorker } from '../../../res-graphs/spot-workers.js';
import { acceptSpotSignal, endPark, spotDrain } from '../../../worker/spot-park.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import type { SimWorldScenario } from '../types.js';

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'QUEUED-CHECKS-KEEP-SPOTS',
  title: 'Waiting checks keep and recover their needed spot machines',
  async run(ctx) {
    const w = spotWorld(join(ctx.universeRoot, 'queued-checks'));
    const base = w.deps();
    const now = base.now;
    const old = new Date(+now - 180 * 60_000).toISOString();
    const offer = base.policy.offers.find(o => o.provider === 'gcp' && o.market === 'spot')!;
    let queued = 9;
    const d: typeof base = { ...base, stateRoot: base.root, placedBatches: () => ({}),
      stageSlots: () => ({ stages: { test: { blocked: 'host-room', cap: 1, queueDepth: 0 } } }),
      deskJobs: () => Array.from({ length: queued }, () => ({ status: 'queued', kind: 'pregate-light', updatedAt: now.toISOString() })) };
    const worker = (n: number, parked = false): SpotWorker => ({
      host: `spot-gcp-${n}`, provider: 'gcp', market: 'spot', region: 'r', zone: 'z', type: 't',
      offerId: offer.id, instanceId: `i-${n}`, publicIp: null, tailnetIp: null, hourlyUsd: 0.33, stage: 'test',
      roles: ['test', 'gate'], state: parked ? 'draining' : 'ready', launchedAt: old, stateAt: old, readyAt: old, firstWorkAt: old, idleSince: old,
      ...(parked ? { why: 'Stage demand fell', burstDraining: true, parkJobs: ['check-1'] } : {}),
    } as SpotWorker);
    mkdirSync(join(d.root, 'spot-workers'), { recursive: true });
    try {
      // With the same idle fleet and no waiting jobs, scale-in must actually be possible.
      queued = 0;
      saveFleet(d, { ...emptyFleet(), workers: Array.from({ length: 3 }, (_, i) => worker(i)) });
      await nodeFacts(d);
      nodeGuard(d);
      const controlCandidates = JSON.parse(readFileSync(join(d.root, 'spot-workers/candidates.json'), 'utf8')).candidates as Array<{ action: string; allowed: boolean }>;
      const controlStates = loadFleet(d.root).workers.map(x => x.state);
      assert.ok(controlStates.includes('draining') || controlCandidates.some(c => c.action === 'retire' && c.allowed), 'idle control must be eligible for scale-in');
      ctx.recorder.event('queued-checks.control', { states: controlStates });
      for (let i = 0; i < 3; i++) endPark(d.root, `spot-gcp-${i}`);
      // With no parking device, the idle retirement path still has its own guard.
      const retirement = { ...d, stateRoot: undefined };
      saveFleet(retirement, { ...emptyFleet(), workers: Array.from({ length: 3 }, (_, i) => worker(i)) });
      await nodeFacts(retirement);
      nodeGuard(retirement);
      const idleCandidates = JSON.parse(readFileSync(join(d.root, 'spot-workers/candidates.json'), 'utf8')).candidates as Array<{ action: string; allowed: boolean }>;
      assert.ok(idleCandidates.some(c => c.action === 'retire' && c.allowed), 'idle control must be eligible for retirement');
      queued = 9;
      saveFleet(retirement, { ...emptyFleet(), workers: Array.from({ length: 3 }, (_, i) => worker(i)) });
      await nodeFacts(retirement);
      nodeGuard(retirement);
      const heldCandidates = JSON.parse(readFileSync(join(d.root, 'spot-workers/candidates.json'), 'utf8')).candidates as Array<{ action: string; allowed: boolean }>;
      assert.equal(heldCandidates.filter(c => c.action === 'retire' && c.allowed).length, 0);
      ctx.recorder.event('queued-checks.retirement-held', { allowed: 0 });
      saveFleet(d, { ...emptyFleet(), workers: Array.from({ length: 3 }, (_, i) => worker(i)) });
      await nodeFacts(d);
      const facts = JSON.parse(readFileSync(join(d.root, 'spot-workers/facts.json'), 'utf8'));
      assert.equal(facts.deskChecksQueued, 9);
      nodeGuard(d);
      const candidates = JSON.parse(readFileSync(join(d.root, 'spot-workers/candidates.json'), 'utf8')).candidates as Array<{ action: string; allowed: boolean; host?: string }>;
      assert.deepEqual(candidates.filter(c => c.action === 'retire' && c.allowed).map(c => c.host), []);
      assert.deepEqual(loadFleet(d.root).workers.map(x => x.state), ['ready', 'ready', 'ready']);
      assert.deepEqual([0, 1, 2].map(i => spotDrain(d.root, `spot-gcp-${i}`)), [null, null, null]);
      ctx.recorder.event('queued-checks.kept', { queued: facts.deskChecksQueued, states: loadFleet(d.root).workers.map(x => x.state) });
      const parked = worker(2, true);
      acceptSpotSignal(d.root, parked.host, 'park', now.toISOString(), +now, () => {}, () => {});
      saveFleet(d, { ...emptyFleet(), workers: [worker(0), worker(1), parked] });
      await nodeFacts(d);
      nodeGuard(d);
      const states = loadFleet(d.root).workers.map(x => x.state);
      assert.deepEqual(states, ['ready', 'ready', 'ready']);
      assert.equal(spotDrain(d.root, parked.host), null);
      nodeGuard(d);
      assert.deepEqual(loadFleet(d.root).workers.map(x => x.state), ['ready', 'ready', 'ready']);
      ctx.recorder.event('queued-checks.returned', { states });
      return { ok: true };
    } finally { w.restoreEnv(); }
  },
}];
