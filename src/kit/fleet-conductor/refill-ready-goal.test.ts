import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadFleetConductorPolicy, readLedger, readyWithoutBrain, type GoalRow } from './graph-nodes.js';
import { repairCellContract } from '../../land-graph/repair-cell.js';
import { refillLoop, refillWhy } from './refill.js';
import { goal, world } from '../../ux-sim/sim-world/fleet/fleet-place-in-two-minutes.js';

test('readyWithoutBrain classifies external, split, and repair-template rows without touching brain-needing rows', () => {
  const p = loadFleetConductorPolicy();
  const base = goal('BASE', 'routed');
  expect(readyWithoutBrain({ ...base, id: 'EXT-1', kind: 'implement', external: true }, p)).toBe(true);
  expect(readyWithoutBrain({ ...base, id: 'SPL-1', kind: 'implement', split: { parent: 'P-1', files: ['src/a.ts'], text: 'CHILD_RESULT SPL-1 pr=' } }, p)).toBe(true);
  expect(readyWithoutBrain({ ...base, id: 'LAND-REPAIR-45398', kind: 'land-repair' }, p)).toBe(true);
  const contract = repairCellContract('LAND-REPAIR-45398', 45398, 'pregate-red');
  expect(readyWithoutBrain({ ...base, id: 'LAND-REPAIR-45398', kind: 'land-repair', contract }, p)).toBe(true);
  expect(readyWithoutBrain({ ...base, id: 'CELL-1', kind: 'implement', contract }, p)).toBe(false);
  expect(readyWithoutBrain({ ...base, id: 'CELL-1', kind: 'implement' }, p)).toBe(false);
});

test('refillWhy treats queued goal files as new work and does not re-trigger on refused or left goals', () => {
  const room = { h1: 1 };
  expect(refillWhy([], room, [], null, [], 1)).toBe('1 goal(s) in queue');
  const last = { at: '2026-12-23T07:00:00Z', run: 'refill-1', room, left: ['G-UNPLACED'], more: false, tried: [] };
  expect(refillWhy([], room, ['G-UNPLACED'], last, [], 0)).toBeNull();
  expect(refillWhy([], room, ['G-UNPLACED', 'G-NEW'], last, [], 0)).toBe('1 new goal(s) ready');
});

for (const given of [false, true]) test(`nodeRefill makes a repair goal ${given ? 'that came with a contract ' : ''}ready without calling brain`, async () => {
  const root = mkdtempSync(join(tmpdir(), 'refill-repair-'));
  try {
    const repair: GoalRow = { ...goal('LAND-REPAIR-45398', 'routed'), kind: 'land-repair', title: 'Fix PR #45398', done: 'PR #45398 is green', why: 'repair', files: ['src/a.ts'], ...(given ? { contract: repairCellContract('LAND-REPAIR-45398', 45398, 'pregate-red') } : {}) };
    const w = world(root, 'repair', { goals: [repair as never], batches: [] });
    let brainCalls = 0;
    Object.assign(w.d('r').ports, { brain: async () => { brainCalls++; return 'brief'; } });
    const r = await w.refill(1);
    expect(r.ready).toBe(1);
    expect(brainCalls).toBe(0);
    const saved = readLedger({ dir: w.dir }).goals['LAND-REPAIR-45398'];
    expect(saved?.status).toBe('verified');
    expect(saved?.brain).toBe('template');
    expect(saved?.contract?.sim?.device).toBe('supervisors');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the refill starts runs for open fleet PRs by its own clock, with no freed seat and no ledger turn needed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'refill-pr-runs-'));
  try {
    const w = world(root, 'pr-runs', { goals: [goal('G-1', 'routed')], batches: [] });
    let asked = 0;
    const d = w.d('r'), ports = Object.assign(d.ports, { startPrRuns: async () => ({ started: [[7, 8], [9]][asked++] ?? [], walking: 2 }) });
    const loop = (roomSec: number) => refillLoop(() => ({ ...d, ports }), { ...d.policy.refill, loopSec: 0.5, everySec: 0.1, roomSec }, async () => ({ outcome: 'busy' }));
    await loop(3600);
    expect(asked).toBe(1);
    await loop(0.1);
    const rows = readFileSync(join(d.dir, 'events.jsonl'), 'utf8').split('\n').filter(l => l.includes('"pr-runs"')).map(l => JSON.parse(l));
    expect(rows.map(r => r.started)).toEqual([[7, 8], [9]]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
