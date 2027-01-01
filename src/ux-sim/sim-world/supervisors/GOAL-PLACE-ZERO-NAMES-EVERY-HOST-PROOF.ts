import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { parseCapacityPolicy, planScale } from '../../../kit/gate-desk/capacity.js';
import { jobKindsPath } from '../../../kit/gate-desk/live.js';
import type { Job } from '../../../kit/gate-desk/index.js';
// PLACE-ZERO-NAMES-EVERY-HOST — 12-22 19:23: «placed 0 · room 0 · 1 host». Two missions had started and waited for their receipt, and five other
// hosts were left out for load or a hold, named only in another row. The same day the desk said «blocked on capability userns» 28 times: eight
// hosts had it and all were busy.
// Real: the place node, admission, the desk's scale tick and the refusal card. Stand-ins: clock, host facts, launch, mission receipt.
import { deepStrictEqual, equal, match, ok } from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { capacityRefusalStreaks, planRefusalEscalation } from '../../../kit/capacity-door/live.js';
import type { CapRow } from '../../../kit/gate-desk/capacity.js';
import { nodeExecution, nodePlace } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { submit } from '../../../kit/gate-desk/index.js';
import { capacityLedgerPath, liveDeskStore, liveDispatchRoom, liveScaleTick, loadJobKinds, readCapRows, refusalStreaks } from '../../../kit/gate-desk/live.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { DEFAULT_HOSTS } from '../../../kit/resource-facts/defaults.js';
import { resetResourceFactsCache } from '../../../kit/resource-facts/facts.js';
import { recordWorldEvents } from '../../../resource-ledger/resource-ledger.js';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import type { SimWorldScenario } from '../types.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';

const now = new Date('2026-12-22T10:23:13.000Z');

/** One place tick over the given 1-minute loads of 16-core hosts, with three missions queued. */
function placeTick(loads: Record<string, number>, receipt: 'unread' | 'running' | 'refused', loadThen = loads) {
  const root = mkdtempSync(join(tmpdir(), 'place-zero-'));
  const facts = Object.entries(loads).map(([host, load1]) => ({ ...missionFact(host, +now, false), paid: false, ncpu: 16, load1, memAvailGb: 92, loadAt: now.toISOString() }));   // not-policy: fixture
  // `loadThen` = the loads the room was measured at, when they differ from the ones admission sees a moment later
  const seen = facts.map(f => ({ ...f, load1: loadThen[f.host]! })), roomInputs = { facts: seen, evidence: seen, slots: null };
  const inputs = { facts, evidence: facts, slots: null }, silent = { event() {} };
  const c = rig(join(root, 'loop-agents', 'fleet-conductor'), 'GOAL-0', () => false, {
    batchHost: hostname => ({ hostname, cpus: 16, load1: 1, freeRamMb: 92_000, totalRamMb: null }),   // not-policy: fixture
    resourceRoom: (h, n, body, bodies) => fleetResourceRoom(h, n, body, +now, root, roomInputs, silent, bodies),
    hosts: (_p, q) => q ? gatePlacement(+now, silent, root, inputs)({ ...q, purpose: 'ta-launch', kind: 'fleet-batch', action: q.body === 'codex-mission' ? 'mission' : 'fleet-goal' }) : Object.keys(loads),
    missionAvailable: h => missionPad(facts.find(f => f.host === h)!, false, null, +now),
    launchMission: () => receipt === 'refused' ? { ok: false, detail: 'ssh: connect timed out' } : { ok: true, id: crypto.randomUUID() },
    readMission: () => receipt === 'unread' ? { unreachable: 'no receipt yet' } : { status: 'running', id: 'receipt' },
    mail: () => true,
  });
  const path = join(c.dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8')), first = l.goals['GOAL-0'];
  l.goals = Object.fromEntries([0, 1, 2].map(i => [`GOAL-${i}`, { ...first, id: `GOAL-${i}`, isolationLevel: 'L3', files: [] }]));   // not-policy: fixture
  writeFileSync(path, JSON.stringify(l));
  const d = c.d(now); nodeExecution(d);
  const plan = join(c.dir, 'execution.json'), row = JSON.parse(readFileSync(plan, 'utf8'));
  row.paths.local.implement = 'mission'; writeFileSync(plan, JSON.stringify(row));
  nodePlace({ ...d, policy: { ...d.policy, yield: { ...d.policy.yield, explorationShare: 0 } } });
  return readFileSync(join(c.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(e => e.kind === 'place-tick').at(-1);
}

export const simWorldScenarios: readonly SimWorldScenario[] = [{
  id: 'GOAL-PLACE-ZERO-NAMES-EVERY-HOST-PROOF',
  title: 'A tick that places nothing names every host and why, and a busy capability is not called a missing one',
  async run(ctx) {
    // C1 what 12-22 19:23 should have said
    const started = placeTick({ 'pad-free': 1, 'pad-full': 40, 'pad-loaded': 15 }, 'unread');   // not-policy: fixture
    ctx.recorder.event('started', started);
    equal(started.placed, 0); ok(started.pending > 0);
    equal(started.reason, '2 started, receipt not read yet');
    deepStrictEqual([started.hostsOut['pad-full'], started.hostsOut['pad-loaded']], ['overloaded', 'overloaded']);
    // E1 the same tick with its receipts read is an ordinary placement
    equal(placeTick({ 'pad-free': 1, 'pad-full': 40 }, 'running').reason, 'placed');   // not-policy: fixture
    // E2 no host has room: all are named and nothing is called started
    const none = placeTick({ 'pad-full': 40, 'pad-loaded': 15 }, 'unread');   // not-policy: fixture
    ctx.recorder.event('none', none);
    deepStrictEqual([none.placed, none.pending, none.reason, none.hostsOut], [0, 0, 'room 0', { 'pad-full': 'overloaded', 'pad-loaded': 'overloaded' }]);

    // E4 a start that fails is on the same row with its cause
    const refused = placeTick({ 'pad-free': 1, 'pad-full': 40 }, 'refused');   // not-policy: fixture
    ctx.recorder.event('refused', refused);
    deepStrictEqual([refused.placed, refused.hostsOut], [0, { 'pad-free': 'launch failed: ssh: connect timed out', 'pad-full': 'overloaded' }]);
    // E5 room was measured, then the load rose and admission refused every free host: each is named with admission's reason
    const rose = placeTick({ 'pad-a': 40, 'pad-b': 44 }, 'unread', { 'pad-a': 1, 'pad-b': 1 });   // not-policy: fixture
    ctx.recorder.event('rose', rose);
    deepStrictEqual([rose.placed, Object.keys(rose.hostsOut).sort()], [0, ['pad-a', 'pad-b']]);
    for (const why of Object.values(rose.hostsOut) as string[]) match(why, /load|core/u);

    // C2 the desk: the hosts that have the capability are busy · E3 no host has it
    const kinds = loadJobKinds(), tag = kinds.kinds.get('sim-scene')!.requiredHostTag!;
    const ask = (closed: Record<string, number>, hosts: { host: string; free: number; tags: string[] }[]): string => {
      const root = mkdtempSync(join(tmpdir(), 'desk-zero-'));
      for (let pr = 1; pr <= 40; pr++) submit(liveDeskStore(root), kinds, { kind: 'sim-scene', by: 'SIM', params: { world: 'ops', scene: 'fixture', pr: String(pr), head: 'a'.repeat(40) } }, +now);   // not-policy: fixture
      const boundary = { room: (lane: string) => lane === 'test-run' ? hosts : [], laneCap: () => null, closedTo: (lane: string) => lane === 'test-run' ? { ...closed } : {} };
      for (const min of [0, 1]) liveScaleTick(root, { nowMs: +now + min * 60_000 }, boundary);   // not-policy: unit conversion
      return readCapRows(capacityLedgerPath(root)).flatMap(r => r.type === 'request' ? [r.why] : [])[0]!;
    };
    const busy = ask({ overloaded: 5, 'room-0': 2 }, [{ host: 'cap-a', free: 0, tags: [tag] }, { host: 'plain', free: 9, tags: [] }]);   // not-policy: fixture
    const missing = ask({}, [{ host: 'plain', free: 9, tags: [] }]);   // not-policy: fixture
    ctx.recorder.event('asks', { busy, missing });
    ok(busy.endsWith(' · 8 host(s) have it, none has room: overloaded 5, room-0 2, no free slot 1'), busy);
    ok(missing.endsWith(' · no host has it'), missing);
    // and the card for repeated refusals repeats what was asked for
    const at = (min: number) => new Date(+now + min * 60_000).toISOString();   // not-policy: unit conversion
    const rows = [1, 2].flatMap(i => [{ type: 'request', id: `r${i}`, at: at(i), lane: 'test-run', kind: 'scale-up', requiredHostTag: tag, why: busy },
      { type: 'response', requestId: `r${i}`, at: at(i), lane: 'test-run', requestKind: 'scale-up', decision: 'refused', why: 'no candidate' }]) as unknown as CapRow[];
    const card = planRefusalEscalation(capacityRefusalStreaks(rows, +now + 3_600_000, { count: 2, windowMin: 90 }), new Set(), +now, [])[0]!;   // not-policy: fixture
    ok(card.card!.detail.includes('none has room: overloaded 5'), card.card!.detail);
    ok(refusalStreaks(rows, +now + 3_600_000, { count: 2, windowMin: 90 })[0]!.asked?.includes('none has room: overloaded 5'));   // not-policy: fixture

    // C3 the real desk room over a world ledger: a host outside the lane has the capability by its probe, not by a tag
    const root = mkdtempSync(join(tmpdir(), 'desk-closed-')), at0 = now.toISOString(), probed = missionFact('elsewhere', +now);
    const readiness = { ...probed.readiness!, passed: [...probed.readiness!.passed!, 'userns'] };
    const env = { RESOURCE_FACTS_LEDGER: join(root, 'world.jsonl'), RESOURCE_FACTS_POLICY: join(root, 'policy.json'), ELANOUS_STATE_DIR: root, ELANOUS_STATE_DIR_SOURCE: 'explicit' };
    const saved = Object.keys(env).map(k => [k, process.env[k]] as const);
    Object.assign(process.env, env);
    try {
      writeFileSync(env.RESOURCE_FACTS_POLICY, JSON.stringify({ hosts: Object.fromEntries(DEFAULT_HOSTS.map(h => [h.host, { roles: [] }])) }));
      for (const [host, has] of [['elsewhere', true], ['without', false]] as const) recordWorldEvents([{ event: 'world-actor', at: at0, by: 'loop:heal/readiness',
        actor: { id: `host:${host}`, host, kind: 'host', mode: 'owner', registered: true, owner: 'RES', meta: { roles: ['hand'], health: 'healthy', registryHealth: 'ready', ncpu: 16, load1: 1, memAvailGb: 60, factsAt: at0,   // not-policy: fixture
          ...(has ? { readiness, capability: healMeasurements(readiness, null) } : {}) } } }], env.RESOURCE_FACTS_LEDGER);
      resetResourceFactsCache();
      const room = liveDispatchRoom(root, +now);
      room.room('test-run');
      const closed = room.closedTo('test-run', kinds.kinds.get('sim-scene')!);
      ctx.recorder.event('closed', closed);
      deepStrictEqual(closed, { 'not in this lane': 1 });
    } finally {
      for (const [k, v] of saved) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      resetResourceFactsCache();
    }
    await mainProof({ universeRoot: ctx.universeRoot ?? mkdtempSync(join(tmpdir(), 'place-main-')) });
    return { ok: true };
  },
}];

async function mainProof(ctx: { universeRoot: string }) {
    const now = new Date('2026-12-22T19:23:00Z');
    const dir = join(ctx.universeRoot, 'place-zero');
    const r = rig(dir, 'ZERO-PROOF', () => false, {
      resourceRoom: host => host === 'chosen' ? { cap: 1, left: 1, slots: 1 } :
        { cap: 0, left: 0, slots: 0, why: host.startsWith('disk') ? 'disk low' : 'overloaded' },
      launch: () => ({ ok: false, detail: 'chosen host refused the launch' }),
    });
    r.hosts = ['chosen', 'load1', 'load2', 'load3', 'disk1', 'disk2'];
    const result = nodePlace(r.d(now));
    assert.equal(result.outcome, 'refused');
    const reasons = JSON.parse(readFileSync(join(dir, 'empty-seat-reasons.json'), 'utf8')).hosts;
    assert.deepEqual(Object.keys(reasons).sort(), [...r.hosts].sort());
    const zeroTick = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).reverse().find(row => row.kind === 'place-tick');
    assert.equal(zeroTick.placed, 0);
    assert.deepEqual(zeroTick.hosts, reasons);
    assert.match(reasons.chosen, /refused the launch/);
    for (const h of ['load1', 'load2', 'load3']) assert.match(reasons[h], /overloaded/);
    for (const h of ['disk1', 'disk2']) assert.match(reasons[h], /disk/);

    const missionDir = join(ctx.universeRoot, 'pending'); mkdirSync(missionDir, { recursive: true });
    const m = rig(missionDir, 'PENDING-PROOF', () => false, {
      missionAvailable: () => ({ door: 'native', why: 'sim' }),
      launchMission: () => ({ ok: true, id: 'pending-mission', pending: true }),
    });
    m.hosts = ['mission-host', 'mission-host-2'];
    const ledgerPath = join(missionDir, 'ledger.json');
    const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
    ledger.goals['PENDING-PROOF-2'] = { ...ledger.goals['PENDING-PROOF'], id: 'PENDING-PROOF-2' };
    writeFileSync(ledgerPath, JSON.stringify(ledger));
    writeFileSync(join(missionDir, 'execution.json'), JSON.stringify({ run: 'sim', paths: { local: { implement: 'mission' }, spot: {} }, limited: {} }));
    const base = m.d(now);
    const d = { ...base, policy: { ...base.policy, yield: { ...base.policy.yield, explorationShare: 0, forcedCapsule: false } } };
    nodePlace(d);
    const tick = readFileSync(join(missionDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).reverse().find(row => row.kind === 'place-tick');
    assert.equal(tick.placed, 0);
    assert.equal(tick.pending, 2);
    assert.equal(tick.reason, 'launching');
    assert.equal(tick.idle, false);

    const kinds = loadJobKinds(), kind = kinds.kinds.get('sim-scene')!;
    assert.ok(kind?.requiredHostTag);
    const job: Job = { schema: 1, key: 'scene', kind: kind.id, by: 'sim', params: {}, status: 'queued', attempt: 0,
      submittedAt: now.toISOString(), queuedAt: now.toISOString(), updatedAt: now.toISOString() };
    const plan = planScale({ jobs: [job], kinds, policy: parseCapacityPolicy(readFileSync(jobKindsPath(), 'utf8')),
      room: { [kind.lane]: 0 }, kindHostRoom: { [kind.id]: 0 }, roomZero: { [kind.lane]: { overloaded: 9 } },
      kindRoomZero: { [kind.id]: { 'disk low': 2 } }, rows: [], state: { lanes: {} }, nowMs: +now });
    const request = plan.requests.find(row => row.jobKind === kind.id);
    assert.ok(request, JSON.stringify(plan));
    assert.match(request.why, /disk low 2/);
    assert.deepEqual(request.reason.roomZero, { 'disk low': 2 });
}
