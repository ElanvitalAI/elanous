// FLEET-CANDIDATES-TRUTH (12-22: 184 broken PRs waited up to 43 hours; 18 ticks each asked for 8 repairs and leased one in total, while the
// same ticks placed small cells). The real place node. Stand-ins: host facts, room, launches, PR view.
import { expect, setDefaultTimeout, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts, type GoalRow, type Ledger } from '../../../kit/fleet-conductor/graph-nodes.js';

setDefaultTimeout(60_000); // the real place node: 5 to 12 seconds on a server at load 45
const base = loadFleetConductorPolicy();
const policy = { ...base, yield: { ...base.yield, capsuleShare: 0 } }; // 출처: 내부 문서 `SIMKIT` §4 — fixture turns the capsule share off for deterministic placement (was explorationShare)
const now = new Date('2026-12-22T05:33:28Z');
type Pad = { subagent: number; mission: number; native?: boolean; brain?: boolean };

/** `cells` small roster cells and `repairs` broken PRs, on pads that hold so many subagent batches and missions. */
function world(cells: number, repairs: number, pads: Record<string, Pad>, stage = 200) {
  const root = mkdtempSync(join(tmpdir(), 'repair-floor-')), dir = join(root, 'state', 'fleet-conductor');
  mkdirSync(dir, { recursive: true });
  const goal = (id: string, kind: string, min: number, extra: Partial<GoalRow>): GoalRow => { const g = { id, title: id, kind, priority: 'P0', version: '0.4.24', world: 'ops', route: 'goal', goal: `${id} goal`,
    why: '', done: 'works', status: 'verified', at: new Date(+now - min * 60_000).toISOString(), attempts: 0, triedHosts: [], ...extra } as GoalRow; return g; };
  const goals: Ledger['goals'] = {};
  for (let i = 0; i < cells; i++) goals[`CELL-${i}`] = goal(`CELL-${i}`, 'implement', 60, { rosterRank: i, isolationLevel: 'L0', verb: 'decide' });
  for (let i = 0; i < repairs; i++) goals[`LAND-REPAIR-${500 + i}`] = goal(`LAND-REPAIR-${500 + i}`, 'land-repair', 2600 - i, {});
  writeFileSync(join(dir, 'ledger.json'), JSON.stringify({ goals, batches: {}, pregates: {} }));
  writeFileSync(join(dir, 'execution.json'), JSON.stringify({ run: 'sim', limited: {}, paths: { local: { 'land-repair': 'mission', implement: 'mission' }, spot: {} } }));
  const order: Array<[string, string[]]> = [];
  const ports: Partial<ConductorPorts> = {
    hosts: (_p, need) => Object.keys(pads).filter(h => !need?.body || pads[h]![need.body === 'subagent' ? 'subagent' : 'mission'] > 0), batchHost: hostname => ({ hostname, cpus: 16, load1: 0, freeRamMb: 64_000, totalRamMb: 64_000 }),
    resourceRoom: (h, _n, body) => { const p = pads[h]!, small = body === 'subagent';
      const used = Object.values(readLedger({ dir }).batches).filter(b => b.host === h && (b.resourceBody === 'subagent') === small).length;
      const cap = small ? p.subagent : p.mission; return { cap, left: Math.max(0, cap - used), slots: Math.max(0, cap - used) }; },
    missionAvailable: h => ({ door: pads[h]!.native === false ? 'none' : 'native', why: 'sim' }),
    missionBrain: ({ host }) => pads[host]!.brain === false ? { wait: 'no login' } : { door: 'native', agent: 'codex', route: null, payer: null, model: null, account: null, pace: null, why: 'sim' },
    accountPin: () => ({ account: null, why: 'sim' }), openPrs: () => [], mail: () => true,
    prView: pr => ({ state: 'OPEN', isDraft: true, title: 'fleet: repair', branch: `fleet/${pr}`, labels: [], head: 'a'.repeat(40) }),
    readMission: () => ({ status: 'running' }),
    implementationCap: () => ({ cap: stage, limit: 'ceiling', why: 'sim' }),
    launchMission: (host, batch, text) => { order.push([host, [text.split(' ')[0]!]]); return { ok: true, id: batch }; },
    launch: (host, _b, rows) => { order.push([host, rows.map(g => g.id)]); return { ok: true, detail: 'launched' }; },
  };
  const d = { dir, now, runId: 'sim', policy, ports: ports as ConductorPorts };
  nodePlace(d);
  const tick = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).filter(e => e.kind === 'place-tick').at(-1);
  const batches = Object.values(readLedger(d).batches).filter(b => b.state === 'placed');
  const placed = batches.flatMap(b => b.goals);
  rmSync(root, { recursive: true, force: true });
  return { tick, order, placed, repairs: placed.filter(id => id.startsWith('LAND-REPAIR')), cells: placed.filter(id => id.startsWith('CELL')) };
}
const pad = (over: Partial<Pad> = {}): Pad => ({ subagent: 2, mission: 2, ...over });

test('C1 · a full queue of small cells leaves the broken PRs their share of every tick, oldest first', () => {
  const w = world(200, 40, { a: pad(), b: pad(), c: pad() }, 9);   // the 12-22 ticks held 3 to 9 places
  expect(w.tick.repair).toMatchObject({ depth: 40, requested: 8 });
  expect(w.tick.repair.leased).toBeGreaterThanOrEqual(3);
  expect(w.repairs).toContain('LAND-REPAIR-500');
  expect(w.cells.length).toBeGreaterThan(0);
});

test('C2 · past its share a repair takes only a seat the cells cannot use', () => {
  const w = world(200, 40, Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}`, pad()])));
  // PLACE-MANY-IN-ONE-PASS lends idle seats: 24 mission seats, 8 asked for, 16 lent. Every seat for small cells holds a cell.
  expect(w.tick.repair).toMatchObject({ requested: 8, leased: 24, lent: 16 });
  expect(new Set(w.repairs).size).toBe(24);
  expect(w.order.filter(([, ids]) => ids[0]!.startsWith('CELL'))).toHaveLength(24);
});

test('E1 · a pad without a mission door, a brain or room for a mission still takes the small cells', () => {
  for (const over of [{ native: false }, { brain: false }, { mission: 0 }] as const) {
    const w = world(90, 10, { only: pad(over) });
    expect(w.repairs).toEqual([]);
    // The places the share left for the 8 repairs may stay open this tick; the batch after them must still start.
    expect(w.cells.length).toBeGreaterThan(world(90, 0, { only: pad(over) }).cells.length - w.tick.repair.requested);
  }
});

test('E2 · a pad with room for one mission and no small batch takes the repair', () => {
  expect(world(90, 10, { only: pad({ subagent: 0, mission: 1 }) }).placed).toEqual(['LAND-REPAIR-509']);
});

test('E3 · no broken PR: the tick is the small cells alone, in roster order', () => {
  const w = world(12, 0, { only: pad() });
  expect(w.repairs).toEqual([]);
  expect(w.cells[0]).toBe('CELL-0');
});
