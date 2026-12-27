// FLEET-CANDIDATES-TRUTH (12-22 11:34: 921 goals queued, msb1 with guardian room 32 and minim5 with 2, placed 0, «no candidates»).
// The real place and read nodes over the real guardian admission (fleetResourceRoom · gatePlacement). Stand-ins: clock, facts, launch.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodeExecution, nodePlace, nodeRead, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { missionPad } from '../../../kit/fleet-conductor/mission-pad.js';
import { fleetResourceRoom, gatePlacement } from '../../../kit/gate-desk/placement.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';

const now = new Date('2026-12-22T02:34:59.000Z');
const later = (min: number) => new Date(+now + min * 60_000);

function world(extra: Partial<ConductorPorts> = {}, level: 'L0' | 'L3' = 'L3') {
  const root = mkdtempSync(join(tmpdir(), 'candidates-truth-'));
  const host = 'busy-local';
  // 24 of 32 cores loaded and 8 kept for test runs: the batch formula says 0 slots, the guardian still admits a mission
  const fact = { ...missionFact(host, +now, false), paid: false, load1: 24 };
  const inputs = (at: Date) => ({ facts: [{ ...fact, loadAt: at.toISOString() }], evidence: [fact], slots: null });
  const launches: string[] = [], mails: Array<{ to: string; body: string }> = [];
  let at = now;
  const c = rig(join(root, 'loop-agents', 'fleet-conductor'), 'GOAL-A', () => false, {
    batchHost: hostname => ({ hostname, cpus: 32, load1: 24, freeRamMb: 60_000, totalRamMb: null }),
    testReservedSlots: () => 8,
    resourceRoom: (h, n, body, bodies) => fleetResourceRoom(h, n, body, +at, root, inputs(at), { event() {} }, bodies),
    hosts: (_purpose, request) => request ? gatePlacement(+at, { event() {} }, root, inputs(at))({ ...request, purpose: 'ta-launch',
      kind: 'fleet-batch', action: request.body === 'codex-mission' ? 'mission' : 'fleet-goal' }) : [host],
    missionAvailable: () => missionPad(fact, false, null, +now),
    launchMission: h => { launches.push(h); return { ok: true, id: crypto.randomUUID() }; },
    readMission: () => ({ status: 'running', id: 'receipt' }),
    mail: (_key, _from, to, body) => { mails.push({ to, body }); return true; },
    ...extra,
  });
  const l = JSON.parse(readFileSync(join(c.dir, 'ledger.json'), 'utf8'));
  l.goals['GOAL-A'].isolationLevel = level;
  if (level === 'L0') l.goals['GOAL-A'].verb = 'decide';   // reading work: a writing goal above the ceiling is a child harness
  writeFileSync(join(c.dir, 'ledger.json'), JSON.stringify(l));
  const events = () => readFileSync(join(c.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { root, c, launches, mails, events, tick: () => events().filter(e => e.kind === 'place-tick').at(-1),
    place: (when = now) => { at = when; const d = c.d(at); nodeExecution(d); return nodePlace(d); } };
}

test('C1 · a host the guardian admits takes a mission even when the batch formula reads zero', () => {
  const w = world();
  try {
    expect(w.place()).toMatchObject({ outcome: 'placed', goals: 1 });
    expect(w.launches).toEqual(['busy-local']);
    expect(w.tick()).toMatchObject({ placed: 1, reason: 'placed' });
    expect(w.tick().red).toBeUndefined();
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('E2 · a light goal without a capsule slot neither takes the host nor hides it from the mission behind it', () => {
  const w = world({}, 'L0');
  try {
    const l = readLedger(w.c.d(now)), light = l.goals['GOAL-A']!;
    l.goals['GOAL-B'] = { ...light, id: 'GOAL-B', verb: undefined, at: '2026-12-22T01:00:00.000Z', isolationLevel: 'L3' };
    writeFileSync(join(w.c.dir, 'ledger.json'), JSON.stringify(l));
    expect(w.place()).toMatchObject({ outcome: 'placed', goals: 1 });
    expect(readLedger(w.c.d(now)).goals).toMatchObject({ 'GOAL-A': { status: 'verified' }, 'GOAL-B': { status: 'placed' } });
    expect(w.tick().holds[0]).toMatchObject({ code: 'host-room', servers: 1, hosts: ['busy-local'] });
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('C2 · a full queue beside an idle host is red: top reason, owner, door — and the owner gets the mail', () => {
  const w = world({ missionBrain: () => ({ wait: 'codex login missing' }) });
  try {
    w.place();
    expect(w.launches).toEqual([]);
    expect(w.tick()).toMatchObject({ placed: 0, idle: true, red: true, queued: 1, reason: 'busy-local: codex login missing',
      holds: [{ code: 'brain-wait', servers: 1, hosts: ['busy-local'], owner: 'GUARDIAN' }] });
    expect(w.tick().holds[0].door).toContain('brain login');
    w.place(later(21));
    expect(w.mails).toHaveLength(1);
    expect(w.mails[0]).toMatchObject({ to: 'GUARDIAN' });
    expect(w.mails[0]!.body).toContain('1 goals queued · top hold: no brain can start a mission');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('E1 · «no candidates» is said only of an empty queue, and a draining host is not idle room', () => {
  const draining = world({ drain: host => ({ host, signal: 'park', at: +now, time: now.toISOString() }) });
  const empty = world();
  try {
    draining.place();
    expect(draining.tick()).toMatchObject({ placed: 0, idle: false, queued: 1, holds: [{ code: 'host-draining', owner: 'GUARDIAN' }] });
    expect(draining.tick().reason).not.toBe('no candidates');
    writeFileSync(join(empty.c.dir, 'ledger.json'), JSON.stringify({ goals: {}, batches: {}, pregates: {} }));
    empty.place();
    expect(empty.tick()).toMatchObject({ placed: 0, reason: 'no candidates', queued: 0 });
    expect(empty.tick().red).toBeUndefined();
  } finally { for (const w of [draining, empty]) rmSync(w.root, { recursive: true, force: true }); }
});

test('E3 · a draining host beside one that stays holds nothing: it only leaves the list', () => {
  const free = ['a', 'b'].length, seats = { cap: free, left: free, slots: free };
  const w = world({ hosts: () => ['draining', 'busy-local'], resourceRoom: () => seats as never, drain: host => host === 'draining' ? { host, signal: 'park', at: +now, time: now.toISOString() } : null });
  try {
    const l = readLedger(w.c.d(now));
    for (let i = 0; i < 40; i++) l.goals[`GOAL-B${i}`] = { ...l.goals['GOAL-A']!, id: `GOAL-B${i}`, at: '2026-12-22T01:00:00.000Z' };
    writeFileSync(join(w.c.dir, 'ledger.json'), JSON.stringify(l));
    w.place();
    expect(w.launches).not.toContain('draining');
    expect(w.launches.length).toBeGreaterThan(0);
    const holds = (w.tick().holds ?? []) as Array<{ code: string }>;
    expect(holds.length).toBeGreaterThan(0);   // more goals than room: the tick says why, and not with the draining host
    expect(holds.map(h => h.code)).not.toContain('host-draining');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});

test('C3 · a roster cell the fleet finished says where its PR stands; a closed PR returns the cell to the queue', async () => {
  const cells = { LANDED: 11, OPEN: 12, CLOSED: 13, NOPR: undefined } as const;
  const policy = loadFleetConductorPolicy();
  const w = world({
    boardList: () => Object.keys(cells).map(id => ({ id, title: id, status: 'yellow', priority: 'P0', doneCriterion: `${id} works` })),
    roster: () => Object.keys(cells),
    openPrsStrict: () => ({ prs: [{ number: 12, title: 'OPEN' }], fetchedAt: +now - 1_000 }), mergedPrs: () => new Set([11]),
    prView: pr => pr === 13 ? { state: 'CLOSED', isDraft: false, head: 'closed-head' } : null,
  });
  try {
    const d = w.c.d(now), l = readLedger(d), base = l.goals['GOAL-A']!;
    l.goals = Object.fromEntries(Object.entries(cells).map(([id, pr]) => [id, { ...base, id, status: 'done' as const, why: 'small cell — one capsule', ...(pr ? { pr } : {}) }]));
    writeFileSync(join(w.c.dir, 'ledger.json'), JSON.stringify(l));
    writeFileSync(join(w.c.dir, 'pr-terminal.json'), JSON.stringify({ 13: { state: 'CLOSED', at: +later(-5) } }));
    await nodeRead({ ...d, policy });
    const why = Object.fromEntries(w.events().filter(e => e.kind === 'roster-blocked').at(-1).cells.map((r: { id: string; why: string }) => [r.id, r.why]));
    expect(why.LANDED).toBe('roster-blocked:fleet-done:landed in #11 · JUDGE-BUTLER judges it');
    expect(why.OPEN).toBe('roster-blocked:fleet-done:PR #12 open · TRAIN-MANAGER lands it');
    expect(why.NOPR).toContain('ended without a PR');
    expect(JSON.stringify(why)).not.toContain('fleet-done:small cell');
    expect(why.CLOSED).toContain('returns to the queue');
  } finally { rmSync(w.root, { recursive: true, force: true }); }
});
