import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capacityAskOf } from '../../../kit/fleet-conductor/index.js';
import { loadFleetConductorPolicy, readLedger } from '../../../kit/fleet-conductor/graph-nodes.js';
import { spotAskPath } from '../../../res-graphs/kpi-capacity.js';
import { nodeFacts, nodeGuard, readHandProof, saveFleet, type StageSlots } from '../../../res-graphs/spot-workers.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';

const scene = 'supervisors/GOAL-SPOT-FORECAST-RESERVATION-ACCOUNTING-PROOF';
const policy = loadFleetConductorPolicy();
const repair = policy.board.kinds.find(k => k.repairsPr)!;

async function replay(review: number, handRole = false, proven = false) {
  const dir = mkdtempSync(join(tmpdir(), 'spot-accounting-'));
  let warm = true;
  const running: Record<string, number> = {};
  const w = spotWorld(dir, {
    conductorDir: dir, launchHosts: () => [], placedBatches: () => ({}), deskRunning: () => running,
    relayRoom: async () => ({ slots: 20 }),
    stageSlots: (): StageSlots => ({ stages: warm ? { pregate: { queueDepth: 1 } }
      : { impl: { queueDepth: 0 }, review: { queueDepth: review, room: 20 } } }),
  });
  try {
    w.setPressure(false);
    const tick = () => w.walk('guardian-spot-workers');
    await tick();
    const d = w.deps();
    // A never-used worker expires at the first-work deadline. Observe the
    // initial pregate job before measuring spare capacity after completion.
    const host = w.fleet().workers[0]!.host;
    running[host] = 1;
    w.tick(d.policy.launchWhen.maxFactAgeMin);
    const busy = w.deps();
    await nodeFacts(busy);
    nodeGuard(busy);
    expect(w.fleet().workers[0]!.firstWorkAt).toBe(w.now.toISOString());
    delete running[host];
    // Observe a full idle window so the expansion guards also see the spare.
    for (let elapsed = 0; elapsed <= d.policy.fleet.idleMin; elapsed += d.policy.launchWhen.maxFactAgeMin) {
      w.tick(d.policy.launchWhen.maxFactAgeMin);
      const sample = w.deps();
      await nodeFacts(sample);
      nodeGuard(sample);
    }
    const fleet = w.fleet();
    expect(fleet.workers).toHaveLength(1);
    const worker = fleet.workers[0]!;
    const hand = d.policy.onboard.hand!;
    const family = d.policy.offers.find(o => o.id === worker.offerId)!.imageFamily;
    expect(worker.roles).not.toContain(hand.role);
    if (handRole) {
      worker.roles = [...worker.roles!, hand.role];
      w.registry[worker.host]!.roles = worker.roles;
      saveFleet(d, fleet);
    }
    if (proven) {
      const path = join(w.root, 'spot-workers', hand.proofDir);
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, family + '.json'), JSON.stringify({ imageFamily: family, host: worker.host,
        at: w.now.toISOString(), batch: scene, envelopes: [{ id: scene, state: 'done', pr: 1 }] }));
    }
    const registration = structuredClone(w.registry[worker.host]);
    const proof = readHandProof(d, family);
    warm = false;
    w.tick(d.policy.launchWhen.maxFactAgeMin);
    const at = w.now.toISOString();
    const ledger = readLedger({ dir });
    for (let i = 1; i <= 20; i++) {
      const id = repair.prefix + i;
      ledger.goals[id] = { id, kind: repair.kind, status: 'verified', at, priority: 'P0', world: 'supervisors',
        version: '0.4.22', title: id, done: id, why: id, goal: id, route: 'goal', attempts: 0, triedHosts: [] }; // source: R-TST16 · fleet-conductor nodeRoute initializes untried goals at zero attempts.
    }
    writeFileSync(join(dir, 'ledger.json'), JSON.stringify(ledger));
    const ask = capacityAskOf({ deficit: 1, freeHosts: 0, waiting: 20, hostSlots: [] }, policy, w.now);
    expect(ask).not.toBeNull();
    mkdirSync(join(w.root, 'kpi-capacity'), { recursive: true });
    writeFileSync(spotAskPath(w.root), JSON.stringify({ at, ...ask, stage: 'impl', by: 'DSP' }));
    await tick();
    const existing = w.fleet().workers.find(r => r.host === worker.host)!;
    expect(w.registry[worker.host]).toEqual(registration);
    expect(existing.roles).toEqual(worker.roles);
    expect(readHandProof(d, family)).toEqual(proof);
    const events = w.events();
    expect(events).toContainEqual(expect.objectContaining({ kind: 'spot-forecast', stage: 'impl', forecast: 20, workers: 1 }));
    return { events, width: d.policy.demand.slotsPerWorker, stage: existing.stage,
      launches: events.filter(e => e.kind === 'launch' && e.stage === 'impl') };
  } finally {
    w.restoreEnv();
    rmSync(dir, { recursive: true, force: true });
  }
}

test(scene + ' · one repair proof worker leaves the rest of the relay for review', async () => {
  const { events, width, stage, launches } = await replay(20);
  expect(events).toContainEqual(expect.objectContaining({ kind: 'spot-forecast', stage: 'review', servable: 20 - width }));
  expect(stage).toBe('pregate');
  expect(launches).toHaveLength(1);
});

for (const { suffix, role, proof, stage, launches } of [
  { suffix: '', role: false, proof: false, stage: 'pregate', launches: 1 },
  { suffix: ' · proof only', role: false, proof: true, stage: 'pregate', launches: 1 },
  { suffix: ' · role only', role: true, proof: false, stage: 'pregate', launches: 1 },
  { suffix: ' · role and proof', role: true, proof: true, stage: 'impl', launches: 0 },
]) {
  test(scene + ' · idle surplus needs both the registered role and its image proof' + suffix, async () => {
    const result = await replay(0, role, proof);
    expect(result.stage).toBe(stage);
    expect(result.launches).toHaveLength(launches);
  });
}
