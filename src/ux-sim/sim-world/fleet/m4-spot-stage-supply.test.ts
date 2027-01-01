import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spotWorld } from './guardian-spot-workers.js';
import { planRemoteLane, planStageCap } from '../../../kit/stage-slots/index.js';
import { liveStageSlotsPolicy } from '../../../kit/stage-slots/live.js';
import { demandExtra, deskAsk, kstDayHoursLeft, loadSpotPolicy, nodeFacts, nodeGuard, nodeDecide, nodeLaunch } from '../../../res-graphs/spot-workers.js';
import type { CapRow } from '../../../kit/gate-desk/capacity.js';

test('seven reclaimed spots relaunch only after the hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm4-reclaim-'));
  const world = spotWorld(root, { firstTries: 14,
    stageSlots: () => ({ stages: { test: { cap: 7, localRoom: 0, signalAgeMin: 0, kpi: { waitPerSlot: 40 } } } }), // 출처: #44281 — M4 장면 기대값(리터럴)
    prices: { 'aws-spot-r8g-2xl-a': 0.05, 'aws-spot-r8g-2xl-b': 0.05, 'aws-spot-r8g-2xl-c': 0.05 },
    stock: { 'aws-spot-r8g-2xl-a': 'nostock', 'aws-spot-r8g-2xl-b': 'nostock' },
  });
  try {
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    expect(world.events().filter(event => event.kind === 'launch')).toHaveLength(7);
    const hosts = world.fleet().workers.map(worker => worker.host);
    for (const host of hosts) {
      world.cloud[host] = { state: 'gone', reason: 'Server.SpotInstanceTermination' };
      world.notices[host] = JSON.stringify({ notice: { action: 'terminate', time: world.now.toISOString(), source: 'Server.SpotInstanceTermination' } });
    }
    world.tick(1);
    await world.walk('guardian-spot-watch');
    await world.walk('guardian-spot-workers');
    expect(world.events().filter(event => event.kind === 'launch')).toHaveLength(7);
    expect(world.events().filter(event => event.kind === 'going-away')).toHaveLength(7);
    world.tick(loadSpotPolicy().massPreemption.holdMin - 1);
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    expect(world.events().filter(event => event.kind === 'launch')).toHaveLength(7);
    world.tick(1);
    await world.walk('guardian-spot-workers');
    expect(world.events().filter(event => event.kind === 'launch')).toHaveLength(14);
    world.tick(1);
    await world.walk('guardian-spot-workers');
    expect(world.events().filter(event => event.kind === 'launch')).toHaveLength(14);
  } finally {
    world.restoreEnv();
    rmSync(root, { recursive: true, force: true });
  }
});

test('monthly VM cap denies launch and raises one decision card', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm4-monthly-budget-'));
  const world = spotWorld(root, { monthSpendUsd: 2200, stageSlots: () => ({ stages: { land: { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) }); // 출처: #44281 — M4 장면 기대값(리터럴)
  const cards: string[] = [];
  const deps = { ...world.deps(), raiseCard: (card: { key: string }) => { cards.push(card.key); return true; } };
  try {
    world.setPressure(true);
    await nodeFacts(deps);
    nodeGuard(deps);
    nodeGuard(deps);
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(0);
    expect(cards).toHaveLength(1);
  } finally {
    world.restoreEnv();
    rmSync(root, { recursive: true, force: true });
  }
});

test('daily cap includes already terminated spot leases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm4-spent-budget-'));
  const world = spotWorld(root, { stageSlots: () => ({ stages: { land: { cap: 1, localRoom: 0, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) }); // 출처: #44281 — M4 장면 기대값(리터럴)
  const cards: string[] = [];
  const base = world.deps();
  // the scene's own cap (literal): $15 already spent today > $12 — the live policy value moves with the burst, the rule does not
  const deps = { ...base, policy: { ...base.policy, budget: { ...base.policy.budget, stageDailyCapUsd: 12 } }, raiseCard: (card: { key: string }) => { cards.push(card.key); return true; } };
  try {
    world.setPressure(true);
    const dir = join(world.root, 'spot-workers');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'fleet.json'), JSON.stringify({ workers: [{ host: 'previous', offerId: 'old', provider: 'aws', market: 'spot', region: 'x', zone: 'x', type: 'x', instanceId: 'old', publicIp: null, tailnetIp: null, hourlyUsd: 3, state: 'retired', launchedAt: '2026-12-14T20:00:00Z', stateAt: '2026-12-15T01:00:00Z', endedAt: '2026-12-15T01:00:00Z', costUsd: 15 }], preemptions: [], lastLaunchAt: null }));
    await nodeFacts(deps);
    nodeGuard(deps);
    await nodeDecide(deps);
    await nodeLaunch(deps);
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(0);
    expect(cards).toHaveLength(1);
    expect(world.events().filter(event => event.kind === 'budget-card')).toHaveLength(1);
  } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
});

test('stage daily budget limits reservations and raises one decision card', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm4-budget-'));
  const world = spotWorld(root, { stageSlots: () => ({ stages: { land: { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) }); // 출처: #44281 — M4 장면 기대값(리터럴)
  const cards: string[] = [];
  const base = world.deps();
  // scene cap $7 (literal): 10:00 KST → 14 h left · 2 × $0.20 × 14 = $5.6 fits · 3 × = $8.4 does not
  const deps = { ...base, policy: { ...base.policy, budget: { ...base.policy.budget, stageDailyCapUsd: 7 } }, raiseCard: (card: { key: string }) => { cards.push(card.key); return true; } };
  try {
    world.setPressure(true);
    await nodeFacts(deps);
    expect(nodeGuard(deps).outcome).toBe('candidates');
    expect((await nodeDecide(deps)).outcome).toBe('launch');
    await nodeLaunch(deps);
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(2);
    expect(cards).toHaveLength(1);
    await nodeLaunch(deps);
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(2);
    expect(cards).toHaveLength(1);
  } finally {
    world.restoreEnv();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the bottleneck stage alone supplies local shortfall', () => {
  const demand = demandExtra({ stages: {
    test: { cap: 10, localRoom: 1, signalAgeMin: 0, kpi: { waitPerSlot: 3 } }, // 출처: #44281 — M4 장면 기대값(리터럴)
    land: { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 5 } }, // 출처: #44281 — M4 장면 기대값(리터럴)
  } }, loadSpotPolicy());
  expect(demand?.extra).toBe(3);
  expect(demand?.why).toContain('land cap 8');
});

test('idle spot is returned when local room fills the stage', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm4-return-'));
  let room = 0;
  const world = spotWorld(root, { stageSlots: () => ({ stages: { land: { cap: 1, localRoom: room, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) }); // 출처: #44281 — M4 장면 기대값(리터럴)
  try {
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(1);
    room = 1;
    await world.walk('guardian-spot-workers');
    world.tick(120);
    await world.walk('guardian-spot-workers');
    expect(world.events().filter(event => event.kind === 'retire')).toHaveLength(1);
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(1);
  } finally {
    world.restoreEnv();
    rmSync(root, { recursive: true, force: true });
  }
});

test('local room satisfies demand even under autoscale pressure', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm4-local-first-'));
  const world = spotWorld(root, { stageSlots: () => ({ stages: { land: { cap: 8, localRoom: 8, signalAgeMin: 0, kpi: { waitPerSlot: 5 } } } }) }); // 출처: #44281 — M4 장면 기대값(리터럴)
  try {
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(0);
  } finally {
    world.restoreEnv();
    rmSync(root, { recursive: true, force: true });
  }
});

test('stage snapshot cap is clamped by available lane room', () => {
  const policy = liveStageSlotsPolicy().stages.land!;
  const plan = planStageCap({
    now: Date.parse('2026-12-15T01:00:00Z'), stage: 'land', policy,
    signals: [], current: 8, lastChangeAt: null, laneRoom: 5, ghShareLeft: null,
  });
  expect(plan.cap).toBe(5);
  expect(plan.requestedCap).toBe(8);
  expect(plan.blocked).toBe('host-room');
  expect(demandExtra({ stages: { land: { cap: plan.cap, requestedCap: plan.requestedCap, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }, loadSpotPolicy())?.extra).toBe(3);
});

test('stage lane room includes both local and spot hosts', () => {
  const lane = planRemoteLane({
    hosts: [
      { host: 'local', ok: true, why: '', capacity: 5, active: 0 }, // 출처: #44281 — M4 장면 기대값(리터럴)
      { host: 'spot-aws-1', ok: true, why: '', capacity: 3, active: 0 }, // 출처: #44281 — M4 장면 기대값(리터럴)
    ],
    need: 8,
    prevOpen: [],
    policy: { slotsPerHost: 8, minOpenHosts: 0 }, // 출처: #44281 — M4 장면 기대값(리터럴)
  });
  expect(lane.room).toBe(8);
  expect(lane.open).toEqual([{ host: 'local', room: 5 }, { host: 'spot-aws-1', room: 3 }]);
});

test('M4-SPOT-STAGE-SHORTFALL: cap 8 and local room 5 launch three spots', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm4-spot-stage-'));
  const stage = { cap: 8, localRoom: 5, signalAgeMin: 0, blocked: 'host-room', kpi: { waitPerSlot: 2 }, lane: { room: 5, roomAll: 5 } }; // 출처: #44281 — M4 장면 기대값(리터럴)
  const world = spotWorld(root, { stageSlots: () => ({ stages: { land: stage } }), prices: { 'aws-spot-r8g-2xl-a': 0.1, 'aws-spot-r8g-2xl-b': 0.1, 'aws-spot-r8g-2xl-c': 0.1 } });
  try {
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(3);
  } finally {
    world.restoreEnv();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const [label, stage] of [
  ['stale', { cap: 8, localRoom: 5, signalAgeMin: 26, kpi: { waitPerSlot: 2 } }], // 출처: #44281 — M4 장면 기대값(리터럴)
  ['no-signal', { cap: 8, localRoom: 5, signalAgeMin: 0, blocked: 'no-signal', kpi: { waitPerSlot: 2 } }], // 출처: #44281 — M4 장면 기대값(리터럴)
  ['missing wait', { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: null } }], // 출처: #44281 — M4 장면 기대값(리터럴)
] as const) {
  test(`guardian does not launch on ${label} stage signal`, async () => {
    const root = mkdtempSync(join(tmpdir(), 'm4-invalid-signal-'));
    const world = spotWorld(root, { stageSlots: () => ({ stages: { land: stage } }) });
    try {
      world.setPressure(false);
      await world.walk('guardian-spot-workers');
      expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(0);
    } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
  });
}

test('guardian does not launch from an old stage snapshot with a formerly fresh signal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'm4-stale-snapshot-'));
  const world = spotWorld(root, { stageSlots: () => ({ at: '2020-01-01T00:00:00Z', stages: { land: { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 2 } } } }) });
  try {
    world.setPressure(false);
    await world.walk('guardian-spot-workers');
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(0);
  } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
});

test('no queue = no spot: a held cap with queue 0 · wait/slot 0 launches nothing through the real guardian graph', async () => {
  for (const [label, stage] of [
    ['queue 0', { cap: 8, localRoom: 5, signalAgeMin: 0, queueDepth: 0, kpi: { waitPerSlot: 0 } }],
    ['wait/slot 0', { cap: 8, localRoom: 5, signalAgeMin: 0, kpi: { waitPerSlot: 0 } }],
  ] as const) {
    const world = spotWorld(mkdtempSync(join(tmpdir(), 'm4-no-queue-')), { prices: { 'aws-spot-r8g-2xl-a': 0.05, 'aws-spot-r8g-2xl-b': 0.05, 'aws-spot-r8g-2xl-c': 0.05 }, stageSlots: () => ({ stages: { land: stage } }) });
    try {
      world.setPressure(false);
      await world.walk('guardian-spot-workers');
      expect([label, world.calls.filter(call => call.startsWith('launch:')).length]).toEqual([label, 0]);
    } finally { world.restoreEnv(); }
  }
});

test('unknown lane host = hold: no launch even under autoscale pressure (no fallback to the global path)', async () => {
  expect(demandExtra({ stages: { land: { cap: 8, localUnknown: true, signalAgeMin: 0, queueDepth: 40, kpi: { waitPerSlot: 5 } } } }, loadSpotPolicy())).toMatchObject({ extra: 0, stageLocal: true, hold: true });
  const world = spotWorld(mkdtempSync(join(tmpdir(), 'm4-unknown-host-')), { prices: { 'aws-spot-r8g-2xl-a': 0.05, 'aws-spot-r8g-2xl-b': 0.05, 'aws-spot-r8g-2xl-c': 0.05 },
    stageSlots: () => ({ stages: { land: { cap: 8, localUnknown: true, signalAgeMin: 0, queueDepth: 40, kpi: { waitPerSlot: 5 } } } }) });
  try {
    world.setPressure(true);
    await world.walk('guardian-spot-workers');
    expect(world.calls.filter(call => call.startsWith('launch:')).length).toBe(0);
  } finally { world.restoreEnv(); }
});

// GUARDIAN-SCALE-ON-DESK-REQUEST (12-09 P0): the desk asked «scale-up test-run +4» for 14 h, the lease pool answered «빈 후보 호스트 없음»
// and spot demand stayed 0 — the scene below is that morning: no stage shortfall, one refused desk request, two ready spots.
const deskRows = (at: string, decision: 'refused' | 'approved' | null, needSlots = 54): CapRow[] => {
  const req = { v: 1, id: 'request-sim-test-run-up', type: 'request', at, by: 'GATE-DESK', why: '대기 목표 초과', kind: 'scale-up', lane: 'test-run', slots: 4, // 출처: 12-09 07:5x capacity.jsonl 요청 +4(리터럴)
    reason: { queued: 437, oldestAgeMin: 828, estMin: 2, targetMin: 10, running: 2, room: 0, needSlots }, ttlMin: 10, expiresAt: at } as CapRow; // 출처: 12-09 07:5x eln job capacity(리터럴)
  if (!decision) return [req];
  return [req, { v: 1, id: 'response-sim', type: 'response', at, by: 'GUARDIAN', why: decision === 'refused' ? '빈 후보 호스트 없음' : '임대 aws2', requestId: 'request-sim-test-run-up', requestKind: 'scale-up',
    lane: 'test-run', decision, grantedSlots: decision === 'approved' ? 4 : 0, hosts: [], leaseIds: [], costEstKrw: 0 } as CapRow]; // 출처: 같은 장면(리터럴)
};

test('GUARDIAN-SCALE-ON-DESK-REQUEST: a refused desk scale-up launches spots above the ready ones', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-ask-'));
  const world = spotWorld(root, { firstTries: 14, stageSlots: () => ({ stages: { land: { cap: 8, localRoom: 8, signalAgeMin: 0, kpi: { waitPerSlot: 5 } } } }) }); // 출처: 12-09 장면 — 단계 부족 0(리터럴)
  try {
    world.setPressure(false);
    const base = world.deps();
    const at = new Date(base.now.getTime() - 5 * 60_000).toISOString();
    // SPOT-STANDING-CLAMP: an ask over the ACCEL ceiling (54 > 27) is trimmed to it, not denied whole.
    const over = { ...base, deskRows: () => deskRows(at, 'refused') };
    await nodeFacts(over);
    expect(nodeGuard(over).outcome).toBe('standing');
    expect(world.events().some(e => (e as { kind?: string }).kind === 'standing-deny')).toBe(false);

    // At the ACCEL ceiling, standing approval covers nine workers, and the whole shortfall is asked for at once (12-26).
    const approved = { ...base, deskRows: () => deskRows(at, 'refused', 27) };
    await nodeFacts(approved);
    expect(nodeGuard(approved).outcome).toBe('standing');
    await nodeLaunch(approved);
    expect(world.calls.filter(call => call.startsWith('launch:'))).toHaveLength(9);
  } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
});

test('desk ask: a filled request, a stale one, or none asks nothing', () => {
  const pol = loadSpotPolicy();
  const now = new Date('2026-12-15T01:00:00Z');
  expect(deskAsk(deskRows('2026-12-15T00:55:00Z', 'approved'), now, pol)).toBeNull();
  expect(deskAsk(deskRows('2026-12-14T23:00:00Z', 'refused'), now, pol)).toBeNull();
  expect(deskAsk([], now, pol)).toBeNull();
  expect(deskAsk(deskRows('2026-12-15T00:55:00Z', null), now, pol)?.workers).toBe(18);
  expect(deskAsk(deskRows('2026-12-15T00:55:00Z', 'refused'), now, pol)?.why).toContain('빈 후보 호스트 없음');
});

test('stage daily cap projects the live rate to the end of the KST day, not 24 h past what the day spent', () => {
  expect(kstDayHoursLeft(new Date('2026-12-15T01:00:00Z'))).toBe(14); // 10:00 KST
  expect(kstDayHoursLeft(new Date('2026-12-08T22:55:00Z'))).toBeCloseTo(16.083, 2); // 07:55 KST (12-09 장면)
});

// SPOT-IDLE-BY-DESK-JOBS (12-09 09:3x 실측: test-run 줄 332 · room 5 · candidates «spot … idle (load/cpu 0.00) — no add above the floor»
// every window while that spot ran gh-bound pr-facts jobs): a spot running desk jobs is busy whatever its load sample says.
test('a low-load spot that runs desk jobs does not hold the scale-up · a truly idle one still does', async () => {
  for (const [deskJobs, expectIdleDeny] of [[0, true], [2, false]] as const) {
    const root = mkdtempSync(join(tmpdir(), 'm4-desk-busy-'));
    const world = spotWorld(root);
    try {
      world.setPressure(true);
      await world.walk('guardian-spot-workers');
      const first = world.fleet().workers.filter(w => w.state === 'ready').map(w => w.host);
      expect(first.length).toBe(1);
      world.load[first[0]!] = 0;   // network-bound desk jobs: load ≈ 0
      // Idle requires continuous desk observations for 30 minutes.
      for (const elapsed of [0, 15, 15]) {
        world.tick(elapsed);
        world.setPressure(true);
        const deps = { ...world.deps(), deskRunning: () => ({ [first[0]!]: deskJobs }) };
        await nodeFacts(deps);
        nodeGuard(deps);
      }
      const cands = readFileSync(join(world.root, 'spot-workers', 'candidates.json'), 'utf8');
      expect({ idleDeny: /idle \(30\/30분 · no desk job or lease\)/.test(cands), launchAllowed: /"action": "launch",\s*"host": null,\s*"allowed": true/.test(cands) })
        .toEqual({ idleDeny: expectIdleDeny, launchAllowed: !expectIdleDeny });
    } finally { world.restoreEnv(); rmSync(root, { recursive: true, force: true }); }
  }
});
