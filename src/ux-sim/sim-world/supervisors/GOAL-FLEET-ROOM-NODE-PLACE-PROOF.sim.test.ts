// FLEET-ROOM-BY-BODY-COST, the two defects its review found (12-22). Real: the place node, admission, the stage cap, the subagent batch
// formula and the shipped policy. Stand-ins: clock, host facts, launch.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { batchHostFromFact, nodeExecution, nodePlace, readLedger, type BatchRow, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { fleetRoomReader, gatePlacement, placementPolicy } from '../../../kit/gate-desk/placement.js';
import { healMeasurements } from '../../../kit/host-readiness/capability.js';
import { loadReadinessContract } from '../../../kit/host-readiness/contract.js';
import { loadReadinessPolicy } from '../../../kit/host-readiness/index.js';
import { fleetInflight, liveFleetSlots } from '../../../kit/stage-slots/live.js';
import type { HostFact } from '../../../kit/resource-facts/types.js';
import { rig } from '../fleet/spot-edge-conductor.js';
import { missionFact } from './GOAL-FLEET-COMMON-RESOURCE-CHECK-V2-PROOF.js';

const now = new Date('2026-12-22T08:46:00.000Z'), HOST = 'worker-a';
const ago = (min: number) => new Date(+now - min * 60_000).toISOString();   // not-policy: unit conversion
const FOLDER = loadReadinessContract().placement!.actions['fleet-goal']!.body_disk_gib!.subagent!, FLOOR = loadReadinessPolicy().room.classes.local.stop_gb;

/** Reading goals (one subagent each) beside one 32-core host that already runs `running` subagents, placed `age` minutes ago. */
function place(o: { goals: number; running?: number; age?: number; diskGib?: number; ticks?: number; rootOnly?: boolean; adopted?: boolean; loadAge?: number; repairs?: number }) {
  const root = mkdtempSync(join(tmpdir(), 'room-place-'));
  const base = missionFact(HOST, +now, false), had = base.readiness!.passed ?? [];
  const readiness = { ...base.readiness!, passed: o.rootOnly ? [...had.filter(c => !c.startsWith('codex') && c !== 'data_disk'), 'root_disk', 'root_scratch', 'relay_status'] : [...had, 'data_disk', 'relay_status'] };
  const fact: HostFact = { ...base, paid: false, ncpu: 32, load1: 8, memAvailGb: 60, loadAt: ago(o.loadAge ?? 0), diskFreeMb: (o.diskGib ?? 1_000) * 1024, readiness, capability: healMeasurements(readiness, null) };
  const inputs = { facts: [fact], evidence: [fact], slots: null }, launched: string[][] = [];
  const gate = gatePlacement(+now, { event() {} }, root, inputs);
  const room = fleetRoomReader(+now, root, inputs, { event() {} });
  const c = rig(join(root, 'loop-agents', 'fleet-conductor'), 'GOAL-0', () => false, {
    implementationCap: (at, ledger) => liveFleetSlots({ now: at, stateRoot: root, inflight: fleetInflight(ledger), facts: [fact] }),
    batchHost: () => batchHostFromFact(fact),
    resourceRoom: (h, n, body, bodies) => room(h, n, body, bodies),
    hosts: (_p, q) => q ? gate({ ...q, purpose: 'ta-launch', kind: 'fleet-batch', action: q.body === 'codex-mission' ? 'mission' : 'fleet-goal' }) : [HOST],
    missionAvailable: () => o.repairs ? { door: 'native', why: 'sim' } : { door: 'none', why: 'sim' },
    missionBrain: () => ({ door: 'native', agent: 'codex', route: null, payer: null, model: null, account: null, pace: null, why: 'sim' }), readMission: () => ({ status: 'running' }), openPrs: () => [],
    prView: (pr: number) => ({ state: 'OPEN', isDraft: true, title: 'fleet: repair', branch: `fleet/${pr}`, labels: [], head: 'a'.repeat(40) }),
    launchMission: (_h: string, id: string, text: string) => { launched.push([text.split(' ')[0]!]); return { ok: true, id }; }, testReservedSlots: () => 0, mail: () => true,
    launch: (_h, _b, rows) => { launched.push(rows.map(g => g.id)); return { ok: true, detail: 'launched' }; },
  } as Partial<ConductorPorts>);
  try {
    const path = join(c.dir, 'ledger.json'), l = JSON.parse(readFileSync(path, 'utf8')), first = l.goals['GOAL-0'];
    l.goals = Object.fromEntries(Array.from({ length: o.goals }, (_, i) => [`GOAL-${i}`, { ...first, id: `GOAL-${i}`, isolationLevel: 'L0', verb: 'decide', files: [] }]));
    for (let i = 0; i < (o.repairs ?? 0); i++) l.goals[`LAND-REPAIR-${i}`] = { ...first, id: `LAND-REPAIR-${i}`, kind: 'land-repair', goal: `LAND-REPAIR-${i} goal`, files: [] };
    for (let i = 0; i < (o.running ?? 0); i++) l.batches[`OUT-${i}`] = { id: `OUT-${i}`, host: HOST, goals: [`OUT-GOAL-${i}`], at: ago(o.age ?? 60), state: 'placed', account: null, executionPath: 'subagent', ...(o.adopted ? { adopted: { cell: 'C', branch: 'b', checkout: '/c', base: 'main', seat: 'OP' } } : {}),
      resourceBody: 'subagent', goalKinds: {}, scheduler: { [`OUT-GOAL-${i}`]: { level: 'L0', tags: [], memoryMb: 2048 } } } as unknown as BatchRow;
    writeFileSync(path, JSON.stringify(l));
    for (let i = 0; i < (o.ticks ?? 1); i++) { const d = c.d(now); nodeExecution(d); nodePlace(d); }
    const bodies = Object.values(readLedger(c.d(now)).batches).filter(b => b.state === 'placed').flatMap(b => b.goals.map(() => b.resourceBody!));
    return { bodies, ids: launched.flat(), batches: launched, out: Object.values(readLedger(c.d(now)).goals).filter(g => g.status === 'placed').length };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('C1 · twenty settled subagents are in the measured RAM and load already: the next ones start', () => {
  expect(place({ goals: 3, running: 20, age: 60 }).ids).toHaveLength(3);
});

test('E1 · the same twenty placed a minute ago are not in the measurement yet: nothing more starts', () => {
  expect(place({ goals: 3, running: 20, age: 1 }).ids).toEqual([]);
});

test('C2 · a batch starts only as many work folders as the free disk holds, over several ticks too', () => {
  const two = FLOOR + 2 * FOLDER + 1;
  expect(place({ goals: 8, diskGib: two }).ids).toHaveLength(2);
  expect(place({ goals: 8, diskGib: two, ticks: 3 }).out).toBe(2);
  expect(place({ goals: 8 }).ids.length).toBeGreaterThan(2);   // the disk was the limit, not the host
});

test('E2 · no room for one folder above the disk floor: nothing starts', () => {
  expect(place({ goals: 8, diskGib: FLOOR + FOLDER - 1 }).ids).toEqual([]);
});

test('C3 · a fixed server that takes no mission and works from its root disk gets its goals through the real stage cap', () => {
  expect(place({ goals: 3, rootOnly: true }).ids).toHaveLength(3);
});

test('E3 · twenty adopted missions that still run do not use up the stage cap a second time', () => {
  expect(place({ goals: 3, running: 20, age: 60, adopted: true }).ids).toHaveLength(3);
});

const COST = loadReadinessContract().placement!.actions['fleet-goal']!;
/** What these bodies need, against what the 32-core host (load 8, 60 GiB free) had left when it was measured. */
const fits = (bodies: string[]): boolean => bodies.length * COST.body_cores! <= 32 - 8
  && bodies.reduce((sum, b) => sum + COST.body_gib![b as 'subagent']!, 0) <= 60;

function checkC4(ticks: number, repairs: number) {
  const { bodies } = place({ goals: 100, repairs, ticks });
  expect(bodies.length).toBeGreaterThan(0);
  expect(fits(bodies)).toBe(true);
  expect(bodies.includes('codex-mission')).toBe(repairs > 0);   // the small cells did not shut the host for the repair
}

test('C4 · a long queue on one empty host: one tick, and three more on the same measurement, stay within what was measured', () => checkC4(1, 0));
for (const [ticks, repairs] of [[1, 40], [8, 0], [8, 40]] as const) {
  test(`C4 · ${ticks} ticks and ${repairs} repairs stay within the measurement`, () => checkC4(ticks, repairs));
}

test('E4 · fresh measurement admits the expected host capacity', () => {
  expect(place({ goals: 100, ticks: 8 }).bodies.length).toBe(15);
});
test('E4 · a measurement of 14 minutes ago does not forget the bodies placed since; past the limit it opens nothing', () => {
  const old = placementPolicy().policy.maxFactAgeMin;
  expect(place({ goals: 100, ticks: 8, loadAge: old - 1 }).bodies.length).toBe(15);
});
test('E4 · recently placed bodies are counted against an old measurement', () => {
  const old = placementPolicy().policy.maxFactAgeMin;
  expect(place({ goals: 100, running: 15, age: 5, loadAge: old - 1 }).ids).toEqual([]);
});
test('E4 · a measurement past the age limit opens nothing', () => {
  const old = placementPolicy().policy.maxFactAgeMin;
  expect(place({ goals: 100, repairs: 40, ticks: 8, loadAge: old + 1 }).ids).toEqual([]);
});
