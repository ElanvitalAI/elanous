import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { liveDeps, nodeAct, readSpotAsk } from '../../../res-graphs/kpi-capacity.js';
import type { CapRow } from '../../../kit/gate-desk/capacity.js';
import { spotWorld } from '../fleet/guardian-spot-workers.js';
import { budgetUsd, loadSpotPolicy, nodeFacts, nodeGuard } from '../../../res-graphs/spot-workers.js';

// Source: SPOT-FORECAST-SERVABLE-DEMAND incident replay. Only observations and cloud I/O are synthetic.
const scene = 'supervisors/GOAL-SPOT-FORECAST-SERVABLE-DEMAND-PROOF';
async function run(opts: Parameters<typeof spotWorld>[1], check: (w: ReturnType<typeof spotWorld>) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'servable-'));
  const w = spotWorld(dir, opts);
  try { w.setPressure(false); await check(w); }
  finally { w.restoreEnv(); rmSync(dir, { recursive: true, force: true }); }
}

const gateAsk = (at: Date): CapRow[] => [{ v: 1, id: 'gate', type: 'request', by: 'GATE-DESK', kind: 'scale-up', lane: 'pregate',
      at: at.toISOString(), expiresAt: at.toISOString(), ttlMin: 1, slots: 3, why: 'Queue over target',
      reason: { queued: 12, running: 0, room: 0, needSlots: 12, oldestAgeMin: 30, estMin: 1, targetMin: 1 } }];

test(scene + ' · shared relay, independent gate, idle drain and busy protection', async () => {
  const at = new Date('2026-12-20T03:00:00Z');
  let slots = 0;
  let unreadable = false;
  const placed: Record<string, number> = {};
  const desk: Record<string, number> = {};
  await run({
    firstTries: 14, now: at,
    deskRows: () => gateAsk(at),
    stageSlots: () => {
      if (unreadable) throw new Error('snapshot unavailable');
      return { stages: { impl: { queueDepth: 40 }, review: { queueDepth: 5 } } };
    },
    relayRoom: async () => ({ slots }), placedBatches: () => placed, deskRunning: () => desk,
    brainHosts: () => Object.entries(placed).map(([host, active]) => ({ host, active, capacity: 3, ok: true, why: '' })), // Source: #58393 · graphs/policies/guardian-spot-workers.yaml demand.slots_per_worker: each simulated brain host has 3 work slots.
  }, async w => {
    const tick = () => w.walk('guardian-spot-workers');
    await tick();
    const gates = w.fleet().workers;
    expect(gates.map(r => r.stage)).toEqual(['pregate', 'pregate', 'pregate', 'pregate']);
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'spot-forecast', stage: 'impl', forecast: 40, servable: 0, reason: expect.stringContaining('Relay capacity') }));
    slots = 6;
    w.tick(1);
    await tick();
    const brains = w.fleet().workers.filter(r => r.stage === 'impl');
    expect(brains).toHaveLength(2);
    expect(w.events().filter(e => e.kind === 'launch' && e.stage === 'impl')).toMatchObject([
      { servable: 6, hourlyUsd: expect.any(Number) }, { servable: 6, hourlyUsd: expect.any(Number) },
    ]);
    expect(w.fleet().workers.some(r => r.stage === 'review')).toBe(false);
    placed[brains[0]!.host] = 1;
    desk[gates[0]!.host] = 1;
    w.tick(1);
    await tick();
    w.tick(28);
    await tick();
    expect(Object.keys(w.registry)).toHaveLength(6);
    expect(w.events().filter(e => e.kind === 'retire')).toHaveLength(0);
    // The ask expires, but the fresh stage snapshot still reports servable queued work, so demand protects every worker.
    for (let cycle = 0; cycle < 3; cycle++) {
      w.tick(w.deps().policy.fleet.idleMin);
      await tick();
      expect(Object.keys(w.registry).sort()).toEqual([
        'spot-aws-sim-1', 'spot-aws-sim-2', 'spot-aws-sim-3',
        'spot-aws-sim-4', 'spot-aws-sim-5', 'spot-aws-sim-6',
      ]);
      expect(w.events().filter(e => e.kind === 'launch')).toHaveLength(6);
    }
    expect(w.events().filter(e => e.kind === 'retire' && e.stage === 'pregate' && e.servable === 0)).toHaveLength(0);
    unreadable = true;
    w.setPressure(true);
    w.tick(1);
    await tick();
    expect(Object.keys(w.registry).sort()).toEqual(['spot-aws-sim-1', 'spot-aws-sim-5', 'spot-aws-sim-6']);
    expect(w.events().filter(e => e.kind === 'drain')).toHaveLength(3);
    // An unreadable demand snapshot protects staged workers; only the idle, unassigned gates drain.
    expect(w.events().filter(e => e.kind === 'retire' && e.stage === 'impl')).toHaveLength(0);
    await tick();
    expect(w.events().filter(e => e.kind === 'launch')).toHaveLength(6);
    expect(w.events().some(e => e.kind === 'forecast-unreadable')).toBe(true);
  });
});

test(scene + ' · budget denial is observable', async () => {
  await run({ monthSpendUsd: budgetUsd(loadSpotPolicy()), stageSlots: () => ({ stages: { ratchet: { queueDepth: 12 } } }) }, async w => {
    await w.walk('guardian-spot-workers');
    expect(w.calls.some(c => c.startsWith('launch:'))).toBe(false);
    expect(w.events().some(e => e.kind === 'guard-deny' && /budget/.test(String(e.deny)))).toBe(true);
  });
});

test(scene + ' · failed reservation releases its slot after backoff', async () => {
  const stock = Object.fromEntries(loadSpotPolicy().offers.map(o => [o.id, 'error' as const]));
  await run({ stock, stageSlots: () => ({ stages: { review: { queueDepth: 3, room: 3 } } }),
    relayRoom: async () => ({ slots: 3 }) }, async w => {
    await w.walk('guardian-spot-workers');
    expect(w.events()).toContainEqual(expect.objectContaining({ kind: 'launch-fail', stage: 'review', servable: 3 }));
    for (const id of Object.keys(stock)) delete stock[id];
    w.tick(w.deps().policy.scaleUp.failureBackoffMin);
    await w.walk('guardian-spot-workers');
    await w.walk('guardian-spot-workers');
    expect(w.fleet().workers.filter(r => r.state === 'ready').map(r => r.stage)).toEqual(['review']);
  });
});

test(scene + ' · M1 keeps the phase minimum after demand ends', async () => {
  let queueDepth = 3;
  await run({ stageSlots: () => ({ stages: { ratchet: { queueDepth } } }) }, async w => {
    await w.walk('guardian-spot-workers');
    expect(Object.keys(w.registry)).toHaveLength(1);
    queueDepth = 0;
    w.tick(w.deps().policy.fleet.idleMin);
    const d = w.deps();
    d.policy.phases.hq_on_cloud.minWorkers = loadSpotPolicy().phases.hq_on_cloud.minWorkers;
    await nodeFacts(d);
    nodeGuard(d);
    const { candidates } = JSON.parse(readFileSync(join(w.root, 'spot-workers/candidates.json'), 'utf8'));
    expect(candidates).not.toContainEqual(expect.objectContaining({ action: 'retire' }));
  });
});

test(scene + ' · M2 independent desk demand survives missing snapshot and ages out', async () => {
  const now = new Date('2026-12-20T03:00:00Z');
  await run({ firstTries: 14, now, deskRows: () => gateAsk(now), stageSlots: () => null }, async w => {
    await w.walk('guardian-spot-workers');
    expect(w.fleet().workers.map(r => r.stage)).toEqual(Array(4).fill('pregate'));
    w.tick(w.deps().policy.demand.deskAskMaxAgeMin + w.deps().policy.fleet.idleMin);
    await w.walk('guardian-spot-workers');
    // Fleet policy allows three routine idle retirements per guard pass.
    expect(Object.keys(w.registry)).toHaveLength(1);
    await w.walk('guardian-spot-workers');
    expect(Object.keys(w.registry)).toHaveLength(0);
  });
});

test(scene + ' · M3 reuse legacy and other-stage spots at a constant target', async () => {
  let stage = 'ratchet';
  const placed: Record<string, number> = {};
  await run({ stageSlots: () => ({ stages: { [stage]: { queueDepth: 6 } } }),
    placedBatches: () => placed, deskRunning: () => ({}) }, async w => {
    const tick = () => w.walk('guardian-spot-workers');
    await tick();
    const fleet = w.fleet();
    expect(fleet.workers).toHaveLength(2);
    delete fleet.workers[0]!.stage;
    writeFileSync(join(w.root, 'spot-workers/fleet.json'), JSON.stringify(fleet));
    stage = 'test';
    w.tick(1);
    await tick();
    expect(w.fleet().workers.map(r => [r.host, r.stage, r.state])).toEqual(fleet.workers.map(r => [r.host, 'test', 'ready']));
    placed[fleet.workers[0]!.host] = 1;
    stage = 'ratchet';
    w.tick(1);
    await tick();
    expect(w.fleet().workers[0]!.stage).toBe('test');
    expect(w.fleet().workers.filter(r => r.stage === 'ratchet' && r.state === 'ready')).toHaveLength(2);
  });
});

test(scene + ' · r2 M1 launch from empty to the phase floor without demand', async () => {
  await run({ stageSlots: () => ({ stages: { ratchet: { queueDepth: 0 } } }) }, async w => {
    const d = w.deps();
    const floor = loadSpotPolicy().phases.hq_on_cloud.minWorkers;
    expect(floor).toBeTruthy();
    d.policy.phases.hq_on_cloud.minWorkers = floor;
    await w.walk('guardian-spot-workers', d);
    await w.walk('guardian-spot-workers', d);
    expect(Object.keys(w.registry)).toHaveLength(floor);
    expect(w.events().filter(e => e.kind === 'launch')).toHaveLength(floor);
  });
});

test(scene + ' · r2 M2 honor a fleet-wide KPI ask alongside a readable snapshot', async () => {
  await run({ stageSlots: () => ({ stages: { test: { queueDepth: 0 } } }) }, async w => {
    const dir = join(w.root, 'kpi-capacity');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'facts.json'), JSON.stringify({ spot: { live: 0 } }));
    writeFileSync(join(dir, 'decision.json'), JSON.stringify({ choice: 'spot', binding: { stage: 'test' } }));
    const d = { ...liveDeps({ input: { vars: { seatState: w.root, stateRoot: w.root } } }), root: w.root, now: w.now };
    expect(nodeAct(d).outcome).toBe('ok');
    expect(readSpotAsk(w.root, w.now)?.stage).toBeUndefined();
    await w.walk('guardian-spot-workers');
    await w.walk('guardian-spot-workers');
    expect(Object.keys(w.registry)).toHaveLength(d.policy.levers.spot.extra);
  });
});

test(scene + ' · r2 M4 reuse an observed idle worker and launch the remaining shortfall', async () => {
  const { demand, fleet, launchWhen } = loadSpotPolicy();
  let stage = 'ratchet';
  let queueDepth = demand.slotsPerWorker;
  const placed: Record<string, number> = {};
  await run({ stageSlots: () => ({ stages: { [stage]: { queueDepth } } }),
    placedBatches: () => placed, deskRunning: () => ({}) }, async w => {
    const tick = () => w.walk('guardian-spot-workers');
    await tick();
    const host = w.fleet().workers[0]!.host;
    placed[host] = 1;
    w.tick(1);
    await tick();
    expect(w.fleet().workers[0]!.firstWorkAt).toBe('2026-12-15T01:01:00.000Z');
    delete placed[host];
    for (let elapsed = 0; elapsed <= fleet.idleMin; elapsed += launchWhen.maxFactAgeMin) {
      w.tick(launchWhen.maxFactAgeMin);
      await tick();
    }
    stage = 'test';
    queueDepth *= 3;
    w.tick(launchWhen.maxFactAgeMin);
    await tick();
    expect(w.fleet().workers[0]).toMatchObject({ host, stage, state: 'ready' });
    expect(w.events().filter(e => e.kind === 'launch' && e.stage === stage)).toHaveLength(2);
    expect(Object.keys(w.registry)).toHaveLength(3);
  });
});

test(scene + ' · r3 M1 sustained autoscale pressure adds one worker above the floor with an empty queue', async () => {
  let queueDepth = loadSpotPolicy().demand.slotsPerWorker;
  await run({ stageSlots: () => ({ stages: { ratchet: { queueDepth } } }) }, async w => {
    await w.walk('guardian-spot-workers');
    const before = Object.keys(w.registry);
    expect(before.length).toBeGreaterThan(w.deps().policy.phases.hq_on_cloud.minWorkers);
    queueDepth = 0;
    w.tick(1);
    w.setPressure(true);
    await w.walk('guardian-spot-workers');
    expect(Object.keys(w.registry)).toHaveLength(before.length + 1);
    expect(w.events().filter(e => e.kind === 'launch')).toHaveLength(before.length + 1);
  });
});

test(scene + ' · unknown brain capacity cannot count a busy spot as full', async () => {
  const placed: Record<string, number> = {};
  await run({
    stageSlots: () => ({ stages: { impl: { queueDepth: 3 } } }),
    relayRoom: async () => ({ slots: 3 }),
    placedBatches: () => placed,
    brainHosts: () => { throw new Error('capacity unavailable'); },
  }, async w => {
    await w.walk('guardian-spot-workers');
    const first = w.fleet().workers.find(worker => worker.stage === 'impl');
    if (!first) throw new Error('expected the initial implementation worker');
    placed[first.host] = 1;
    w.tick(1);
    await w.walk('guardian-spot-workers');
    expect(w.events().filter(e => e.kind === 'launch' && e.stage === 'impl')).toHaveLength(1);
  });
});

test(scene + ' · a partially occupied brain spot does not add demand', async () => {
  const placed: Record<string, number> = {};
  await run({
    stageSlots: () => ({ stages: { impl: { queueDepth: 3 } } }),
    relayRoom: async () => ({ slots: 3 }),
    placedBatches: () => placed,
    brainHosts: () => Object.entries(placed).map(([host, active]) => ({ host, active, capacity: 3, ok: true, why: '' })), // Source: #58393 · graphs/policies/guardian-spot-workers.yaml demand.slots_per_worker: each simulated brain host has 3 work slots.
  }, async w => {
    await w.walk('guardian-spot-workers');
    const first = w.fleet().workers.find(worker => worker.stage === 'impl');
    if (!first) throw new Error('expected the initial implementation worker');
    placed[first.host] = 1;
    w.tick(1);
    await w.walk('guardian-spot-workers');
    expect(w.events().filter(e => e.kind === 'launch' && e.stage === 'impl')).toHaveLength(1);
  });
});

test(scene + ' · duplicate fleet rows count a full host once', async () => {
  const placed: Record<string, number> = {};
  await run({
    stageSlots: () => ({ stages: { impl: { queueDepth: 3 } } }),
    relayRoom: async () => ({ slots: 3 }),
    placedBatches: () => placed,
    brainHosts: () => Object.entries(placed).map(([host, active]) => ({ host, active, capacity: 3, ok: true, why: '' })), // Source: #58393 · graphs/policies/guardian-spot-workers.yaml demand.slots_per_worker.
  }, async w => {
    await w.walk('guardian-spot-workers');
    const path = join(w.root, 'spot-workers', 'fleet.json');
    const fleet = JSON.parse(readFileSync(path, 'utf8'));
    const worker = fleet.workers.find((row: { stage: string }) => row.stage === 'impl');
    if (!worker) throw new Error('expected the initial implementation worker');
    placed[worker.host] = 3;
    fleet.workers.push({ ...worker });
    writeFileSync(path, JSON.stringify(fleet));
    await nodeFacts(w.deps());
    const facts = JSON.parse(readFileSync(join(w.root, 'spot-workers', 'facts.json'), 'utf8'));
    const plan = facts.demand.plan.find((row: { stage: string }) => row.stage === 'impl');
    expect(plan.reason).toContain('1 full spots');
    expect(plan.workers).toBe(2);
  });
});

test(scene + ' · a full brain spot adds demand through the real launch path', async () => {
  let queueDepth = 3;
  const placed: Record<string, number> = {};
  await run({
    stageSlots: () => ({ stages: { impl: { queueDepth } } }),
    relayRoom: async () => ({ slots: 3 }),
    placedBatches: () => placed,
    brainHosts: () => Object.entries(placed).map(([host, active]) => ({ host, active, capacity: 3, ok: true, why: '' })), // Source: #58393 · graphs/policies/guardian-spot-workers.yaml demand.slots_per_worker: each simulated brain host has 3 work slots.
  }, async w => {
    await w.walk('guardian-spot-workers');
    const first = w.fleet().workers.find(worker => worker.stage === 'impl');
    if (!first) throw new Error('expected the initial implementation worker');
    placed[first.host] = 3;
    w.tick(1);
    await w.walk('guardian-spot-workers');
    if (w.fleet().workers.filter(worker => worker.stage === 'impl').length <= 1)
      throw new Error('a full implementation spot did not add demand');
  });
});
