// REPAIR-TURNS (12-22: 171 repairs waiting, 8 requested, 0 leased for hours). A mission carries one goal, and the batch mix rounded its
// feature share up to that one goal every time. The real place node; stand-ins: clock, doors, launch, PR facts.
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, nodePlace, readLedger, type ConductorPorts } from '../../../kit/fleet-conductor/graph-nodes.js';
import { rig } from '../fleet/spot-edge-conductor.js';

const start = Date.parse('2026-12-22T02:35:00.000Z');
const base = loadFleetConductorPolicy();
const rule = base.board.kinds.find(k => k.repairsPr)!;

/** `ticks` ticks with one free host each: the kind each tick launched, in order. */
function run(o: { share: number; ticks: number; repairs?: number; features?: number; unread?: boolean; door?: 'native' | 'relay' }) {
  const root = mkdtempSync(join(tmpdir(), 'repair-turns-'));
  const kinds: string[] = [];
  let reads = 0;
  const maxReads: number[] = [];
  try {
    const hosts = Array.from({ length: o.ticks }, (_, i) => `hand-${i}`);
    let tick = 0;
    const ports: Partial<ConductorPorts> = {
      hosts: () => [hosts[tick]!],
      missionAvailable: () => ({ door: o.door ?? 'native', why: 'sim' }),
      batchHost: hostname => ({ hostname, cpus: 8, load1: 7, freeRamMb: 60_000, totalRamMb: null }),   // room for one capsule
      prepareRelayMission: () => ({ ok: true, url: 'http://relay.invalid' }),
      launchMission: (_h, _b, _goal, _launch, pr) => { kinds.push(pr ? 'repair' : 'feature'); return { ok: true, id: crypto.randomUUID() }; },
      readMission: () => ({ status: 'running', id: 'r' }),
      prView: pr => { reads++; return o.unread ? null : { state: 'OPEN', isDraft: false, title: 'fix', branch: 'fleet/' + pr, labels: [], head: pr.toString(16).padStart(40, '0') }; },
    };
    const c = rig(join(root, 'loop-agents', 'fleet-conductor'), 'CELL-0', () => false, ports);
    const l = readLedger(c.d(new Date(start))), feature = l.goals['CELL-0']!;
    l.goals = {};
    for (let i = 0; i < (o.features ?? 12); i++) l.goals[`CELL-${i}`] = { ...feature, id: `CELL-${i}`, isolationLevel: 'L3' };
    for (let i = 1; i <= (o.repairs ?? 40); i++) {
      const id = rule.prefix + (100 + i);
      l.goals[id] = { ...feature, id, title: id, kind: rule.kind, world: 'land', goal: 'Repair the RED PR' };
    }
    writeFileSync(join(c.dir, 'ledger.json'), JSON.stringify(l));
    for (; tick < o.ticks; tick++) {
      const d = { ...c.d(new Date(start + tick * 60_000)), policy: { ...base, mix: { ...base.mix, featureShare: o.share }, yield: { ...base.yield, explorationShare: 0 } } };
      writeFileSync(join(c.dir, 'execution.json'), JSON.stringify({ run: d.runId, limited: {}, paths: { local: { implement: 'mission', [rule.kind]: 'mission' }, spot: {} } }));
      reads = 0;
      nodePlace(d);
      maxReads.push(reads);
    }
    const ticks = readFileSync(join(c.dir, 'events.jsonl'), 'utf8').trim().split('\n').map(x => JSON.parse(x)).filter(e => e.kind === 'place-tick');
    return { kinds, leased: ticks.reduce((n, e) => n + e.repair.leased, 0), kMax: ticks[0].repair.kMax as number, maxReads: Math.max(...maxReads) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
const count = (kinds: string[], kind: string) => kinds.filter(k => k === kind).length;

test('one mission a tick: share 0.5 alternates repairs and new work', () => {
  const r = run({ share: 0.5, ticks: 6 });
  expect(r.kinds).toHaveLength(6);
  expect(r.leased).toBe(3);
  expect(r.kinds.slice(1).every((k, i) => k !== r.kinds[i])).toBeTrue();
});

test('share 0.33 gives one new cell to two repairs', () => {
  const r = run({ share: 0.33, ticks: 6 });
  expect([count(r.kinds, 'feature'), count(r.kinds, 'repair')]).toEqual([2, 4]);
});

test('one side empty: the other takes every slot', () => {
  expect(run({ share: 0.5, ticks: 4, repairs: 0 }).kinds).toEqual(Array(4).fill('feature'));
  expect(run({ share: 0.5, ticks: 4, features: 0 }).kinds).toEqual(Array(4).fill('repair'));
});

test('repairs whose PR cannot be read: the slot still goes to new work, at a bounded number of PR reads', () => {
  const r = run({ share: 0.33, ticks: 4, unread: true });
  expect(r.kinds).toEqual(Array(4).fill('feature'));
  expect(r.maxReads).toBeLessThanOrEqual(r.kMax + 1);
});

test('a relay-only host cannot repair and keeps taking new work', () => {
  expect(run({ share: 0.33, ticks: 3, door: 'relay' }).kinds).toEqual(Array(3).fill('feature'));
});
