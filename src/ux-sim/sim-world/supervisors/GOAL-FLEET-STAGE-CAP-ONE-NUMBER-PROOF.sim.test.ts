// FLEET-CANDIDATES-TRUTH (12-22 13:27: 1,000 goals queued, the 16-core pad admitted 8 missions, the stage cap counted it as 2; the tick
// stopped at 14 of 13 with four slots free and no event). The real place node, the real admission, the real stage cap.
// Stand-ins: clock, host facts, launch, mission receipt.
import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { nodeExecution, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { fleetResourceRoom, gatePlacement, hostBatchLimit, typecheckKeepGb } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadTscRadiusPolicy } from '../../../kit/tsc-radius/live.js';
import { admitSlot } from '../../../kit/tsc-radius/slot-ledger.js';
import { loadCapacityPolicy } from '../../../kit/resource-facts/capacity.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { fleetInflight, fleetMissionRoom, liveFleetSlots, stageSlotsSnapshotPath, type FleetStageCap } from '../../../kit/stage-slots/live.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';

const now = new Date('2026-12-22T04:27:58.000Z');
const fleet = loadReadinessContract().placement!.actions['fleet-goal']!;
const FLOOR = loadCapacityPolicy().minMemAvailGb!;

/** The host as a guardian spot measures it: relay lease and data disk, no codex mirror and no GitHub login. */
function relaySpot(f: HostFact, host: string): HostFact {
  const readiness = { ...f.readiness!, passed: [...(f.readiness!.passed ?? []).filter(id => !['codex_mirror', 'gh_auth', 'brain_login'].includes(id)), 'relay_status', 'data_disk'] };
  return { ...f, host, preemptible: true, readiness, capability: healMeasurements(readiness, null) };
}

/** `goals` missions queued beside one 16-core pad with 92 GB free. */
function world(goals: number, cap: ConductorPorts['implementationCap'] | undefined, extra: Partial<ConductorPorts> = {}, shape: (f: HostFact) => HostFact = f => f, edit: (g: Record<string, unknown>, i: number) => void = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'stage-cap-one-'));
  const host = 'pad-16', out = 'pad-full';
  const fact = shape({ ...missionFact(host, +now, false), paid: false, ncpu: 16, load1: 1, memAvailGb: 92, loadAt: now.toISOString() });
  const loaded = { ...missionFact(out, +now, false), paid: false, ncpu: 16, load1: 40, memAvailGb: 92, loadAt: now.toISOString() };
  const inputs = { facts: [fact, loaded], evidence: [fact, loaded], slots: null };
  const launches: string[] = [];
  const c = rig(join(root, 'loop-agents', 'fleet-conductor'), 'GOAL-0', () => false, {
    batchHost: hostname => ({ hostname, cpus: 16, load1: 1, freeRamMb: 92_000, totalRamMb: null }),
    resourceRoom: (h, n, body, bodies) => fleetResourceRoom(h, n, body, +now, root, inputs, { event() {} }, bodies),
    hosts: (_p, q) => q ? gatePlacement(+now, { event() {} }, root, inputs)({ ...q, purpose: 'ta-launch', kind: 'fleet-batch',
      action: q.body === 'codex-mission' ? 'mission' : 'fleet-goal' }) : [host, out],
    missionAvailable: () => missionPad(fact, false, null, +now),
    launchMission: h => { launches.push(h); return { ok: true, id: crypto.randomUUID() }; },
    readMission: () => ({ status: 'running', id: 'receipt' }),
    mail: () => true, ...(cap ? { implementationCap: cap } : {}), ...extra,
  });
  const l = JSON.parse(readFileSync(join(c.dir, 'ledger.json'), 'utf8')), first = l.goals['GOAL-0'];
  l.goals = Object.fromEntries(Array.from({ length: goals }, (_, i) => { const g = { ...first, id: `GOAL-${i}`, isolationLevel: 'L3', files: [] }; edit(g, i); return [g.id, g]; }));
  writeFileSync(join(c.dir, 'ledger.json'), JSON.stringify(l));
  const events = () => readFileSync(join(c.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { root, fact, launches, events, tick: () => events().filter(e => e.kind === 'place-tick').at(-1),
    stuck: () => JSON.parse(readFileSync(join(c.dir, 'place-stuck.json'), 'utf8')), ledger: () => readLedger(c.d(now)),
    place: () => { const d = c.d(now); nodeExecution(d);
      // the live plan of 12-22: implement goals go out as missions
      const plan = join(c.dir, 'execution.json'), row = JSON.parse(readFileSync(plan, 'utf8'));
      row.paths.local.implement = 'mission'; writeFileSync(plan, JSON.stringify(row));
      return nodePlace({ ...d, policy: { ...d.policy, yield: { ...d.policy.yield, explorationShare: 0 } } }); }, end: () => rmSync(root, { recursive: true, force: true }) };
}

test('C1 · the stage cap and admission give one host the same number, idle and half full', () => {
  const w = world(1, undefined);
  try {
    const gib = fleet.body_gib!['codex-mission']!, expected = Math.min(16, Math.floor((92 - typecheckKeepGb(w.fact)) / gib), Math.floor((16 - w.fact.load1!) / fleet.body_cores!));
    expect(expected).toBeGreaterThan(Math.floor(16 / fleet.cores_per_batch!));   // the old stage formula gave this host fewer
    for (const running of [0, 2]) {
      const expected = running + Math.min(Math.floor((92 - typecheckKeepGb(w.fact) - running * gib) / gib), Math.floor((16 - w.fact.load1! - running * fleet.body_cores!) / fleet.body_cores!));
      const admission = fleetResourceRoom('pad-16', running, 'codex-mission', +now, w.root, { facts: [w.fact], evidence: [w.fact], slots: null }, { event() {} });
      expect(admission.cap).toBe(expected);
      expect(fleetMissionRoom([w.fact], +now, new Map([['pad-16', running]]))).toBe(admission.cap);
    }
    expect(fleetMissionRoom([{ ...w.fact, memAvailGb: 5 }], +now, new Map([['pad-16', 4]]))).toBe(4);
    // a host whose RAM is spent keeps what it runs: it never eats the room of an idle peer
    expect(hostBatchLimit(fleet, { ...w.fact, memAvailGb: 5 }, FLOOR, 'codex-mission', 4)).toBe(4);
  } finally { w.end(); }
});

test('C4 · a host filled to its limit can still start the type check of a body, at every size of host', () => {
  const slots = loadTscRadiusPolicy().slots;
  for (const [total, spot] of [[123, false], [61, false], [30, true]] as const) for (const body of ['subagent', 'child-harness', 'codex-mission'] as const) {
    const f = { ncpu: 64, memAvailGb: total - 2, preemptible: spot, ...(spot ? { spotProfile: { tailnetIp: null, ramGiB: total } } : {}) };
    const gib = fleet.body_gib![body]!, n = hostBatchLimit({ ...fleet, batches_max: 64, body_cores: undefined }, f, FLOOR, body, 0);   // RAM alone
    expect(n).toBeGreaterThan(0);
    // the real queue of the host, with every body at the cost it is charged
    const left = { totalGb: total, availableGb: f.memAvailGb - n * gib };
    for (const kind of ['affected', 'pwa-env'] as const) expect(admitSlot(kind, [], left, slots, slots.gbTsgo[kind]).ok).toBe(true);
    // and no body is held back for more than that
    if (total >= 64) expect(admitSlot('pwa-env', [], { ...left, availableGb: left.availableGb - gib }, slots, slots.gbTsgo['pwa-env']).ok).toBe(false);
  }
});

test('C2 · the stage cap that stops a tick with a host still free is named: limit, numbers, free host, owner', () => {
  const cap: FleetStageCap = { cap: 2, limit: 'stage-table', why: 'host room 9 · stage table 2 · ceiling 40' };
  const w = world(12, () => cap);
  try {
    w.place();
    expect(w.launches).toHaveLength(2);
    expect(w.events().filter(e => e.kind === 'stage-cap-held')).toMatchObject([{ limit: 'stage-table', cap: 2, running: 0, started: 2, waiting: 10, hostsFree: ['pad-16'], why: cap.why }]);
    expect(w.tick()).toMatchObject({ placed: 2, placeable: 10, placeableRepairs: 0 });
    expect(w.tick().holds).toMatchObject([{ code: 'stage-cap', goals: 10, owner: 'GUARDIAN' }]);
    expect(w.tick().holds[0].why).toContain('cap 2 is reached (stage-table · 0 running, 2 started');
  } finally { w.end(); }
});

test('C3 · with one number the pad fills to its admission cap, and what is left waits for a host by name', () => {
  let read: FleetStageCap | undefined;
  const w = world(12, (_at, ledger) => (read = { cap: fleetMissionRoom([w.fact], +now, fleetInflight(ledger)), limit: 'host-room', why: '' }));
  try {
    w.place();
    expect(w.launches).toHaveLength(read!.cap);
    const left = 12 - read!.cap;
    expect(w.tick()).toMatchObject({ placed: read!.cap, placeable: left });
    expect(w.stuck()).toMatchObject({ placeable: left, placeableRepairs: 0 });
    expect(w.events().find(e => e.kind === 'hosts-out').hosts).toEqual({ 'pad-full': 'overloaded' });
    expect(w.tick().holds.reduce((n: number, h: { goals: number }) => Math.max(n, h.goals), 0)).toBe(left);
  } finally { w.end(); }
});

test('E1 · a ceiling, a missing brain and a full lane are not demand for another host', () => {
  const ceiling = world(5, () => ({ cap: 1, limit: 'ceiling', why: '' }));
  const brain = world(5, () => 40, { missionBrain: () => ({ wait: 'codex login missing' }) });
  const lane = world(3, () => 40, {}, undefined, g => { g.split = { files: ['src/a.ts'] }; });   // paths only the overlap map reads: they used to leave the queue without a word
  try {
    for (const w of [ceiling, brain, lane]) w.place();
    expect(ceiling.tick()).toMatchObject({ placed: 1, placeable: 0, holds: [{ code: 'stage-cap', goals: 4 }] });
    expect(brain.tick()).toMatchObject({ placed: 0, placeable: 0, holds: [{ code: 'brain-wait', goals: 5 }] });
    expect(lane.tick()).toMatchObject({ placed: 1, placeable: 0, holds: [{ code: 'file-lane', goals: 2 }] });
  } finally { for (const w of [ceiling, brain, lane]) w.end(); }
});

test('E3 · one host without a mission door does not hide the demand of the rest', () => {
  const w = world(12, () => 40, { missionAvailable: () => ({ door: 'none', why: 'gh_auth missing' }) }, f => relaySpot(f, f.host));
  try {
    w.place();
    expect(w.tick()).toMatchObject({ placed: 0, placeable: 12 });
    expect(w.tick().holds.map((h: { code: string }) => h.code)).toContain('mission-door');
  } finally { w.end(); }
});

test('E4 · a relay spot without the mission bundle raises the stage cap by what admission gives its capsules', () => {
  const w = world(1, undefined);
  try {
    const spot = relaySpot(w.fact, 'relay-spot');
    expect(fleetMissionRoom([{ ...spot, capability: {} }], +now)).toBe(0);
    const admission = fleetResourceRoom('relay-spot', 0, 'child-harness', +now, w.root, { facts: [spot], evidence: [spot], slots: null }, { event() {} });
    expect(admission.cap).toBeGreaterThan(0);
    expect(fleetMissionRoom([spot], +now)).toBe(admission.cap);
  } finally { w.end(); }
});

test('E2 · an unreadable stage table says so instead of a silent zero', () => {
  const root = mkdtempSync(join(tmpdir(), 'stage-cap-read-'));
  try {
    const path = stageSlotsSnapshotPath(root);
    mkdirSync(dirname(path), { recursive: true });
    const read = liveFleetSlots({ now: +now, stateRoot: root, inflight: new Map() });
    expect(read.why).toContain('no fresh table');
    writeFileSync(path, JSON.stringify({ at: now.toISOString(), stages: { 'fleet-impl': { cap: 7 } } }));
    expect(liveFleetSlots({ now: +now, stateRoot: root, inflight: new Map() }).why).toContain('stage table 7');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
