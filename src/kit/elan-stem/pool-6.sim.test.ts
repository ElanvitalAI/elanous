import { afterAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';
import { runSimKit } from '../../ux-sim/simkit/run.js';
import { loadStemPolicy, planHematopoiesis, type StemCell } from './index.js';
import * as stem from './index.js';

const runCytokineTick: typeof stem.runCytokineTick = (...args) => {
  expect(typeof stem.runCytokineTick).toBe('function');
  return stem.runCytokineTick(...args);
};

const parent = mkdtempSync(join(tmpdir(), 'simkit-hsc-pool-6-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

const ids = ['ELAN-HSC-POOL-6', 'ELAN-HSC-POOL-6-EDGE', 'ELAN-HSC-POOL-6-EVENT'];

for (const id of ids) {
  test(`SimKit executes land/${id} across five seeds`, async () => {
    const result = await runSimKit({ ref: `land/${id}`, seeds: [1, 2, 3, 4, 5], engine: 'graph', isolate: 'inline', parent, publish: () => null, sourceHead: null });
    expect(result.graphStatus).toBe('done');
    expect(result.receipt.scenes).toEqual([id]);
    expect(result.receipt.verdict).toBe('green');
    expect(result.receipt.totals).toMatchObject({ runs: 5, pass: 5, failures: 0 });
  }, 120_000);
}

test('POOL-6 scenes and independent expectations are registered in the land universe', () => {
  const pack = parse(readFileSync(new URL('../../ux-sim/worlds/packs/land/hsc-pool.yaml', import.meta.url), 'utf8'));
  const expected = JSON.parse(readFileSync(new URL('../../ux-sim/worlds/expect/land/hsc-pool.json', import.meta.url), 'utf8'));
  for (const id of ids) {
    expect(pack.scenarios.map((scene: { id: string }) => scene.id)).toContain(id);
    expect(expected.entries[`land/${id}`]?.expect).toBe('green');
  }
});

test('twenty units of demand grow stem and thirty minutes of zero demand shrink idle cells', () => {
  const policy = loadStemPolicy();
  const cells = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, lineage: 'stem', host: 'fleet-1', hostClass: 'fleet', jobs: 0 }));
  const base = { policy, jobs: [], history: [], nowMs: 1_800_000, lastDemandMs: 0 };
  expect(planHematopoiesis({ ...base, cells: cells.slice(0, 1), signals: { needs_merge: 20 } }).targets.stem).toBe(20);
  expect(planHematopoiesis({ ...base, cells, signals: {} }).targets.stem).toBe(1);
  expect(planHematopoiesis({ ...base, cells, signals: {}, nowMs: 1_799_999 }).targets.stem).toBe(20);
});

test('supervisor graph observes, judges, gates and applies with a controlled clock', async () => {
  let nowMs = 0;
  let signal = 20;
  let lastDemandMs: number | null = null;
  let zeroSinceMs: number | null = null;
  let cells: StemCell[] = [{ id: 'c0', lineage: 'stem', host: 'fleet-1', hostClass: 'fleet', jobs: 0 }];
  const tick = () => runCytokineTick({
    root: parent,
    observe: async () => ({ nowMs, lastDemandMs, zeroSinceMs, signals: { needs_merge: signal }, cells, hostRoom: 19, budgetRoom: 19 }),
    apply: async (plan, observedLastDemandMs, observedZeroSinceMs) => {
      lastDemandMs = observedLastDemandMs;
      zeroSinceMs = observedZeroSinceMs;
      for (const spawn of plan.spawn) for (let i = 0; i < spawn.n; i++) cells.push({ id: `c${cells.length}`, lineage: spawn.lineage, host: 'fleet-1', hostClass: 'fleet', jobs: 0 });
      cells = cells.filter(cell => !plan.shrink.includes(cell.id));
    },
  });
  expect((await tick()).path).toEqual(['observe', 'judge', 'gate', 'apply', 'done']);
  expect(cells).toHaveLength(20);
  signal = 0;
  await tick();
  nowMs = 1_799_999;
  await tick();
  expect(cells).toHaveLength(20);
  nowMs = 1_800_000;
  await tick();
  expect(cells).toHaveLength(1);
}, 120_000);

test('declared demand event runs once and unknown or duplicate events cannot apply', async () => {
  const event = { eventId: 'contract-event', dedupeKey: 'contract-event', type: 'cytokine.demand', at: new Date(0).toISOString(), payload: { demand: 20 } };
  let applied = 0;
  const ports = { root: parent,
    observe: async (input?: unknown) => ({ nowMs: 0, lastDemandMs: null,
      signals: { needs_merge: (input as { demand: number }).demand }, cells: [] as StemCell[], hostRoom: 20, budgetRoom: 20 }),
    apply: async () => { applied++; },
  };
  expect((await runCytokineTick({ ...ports, event })).path).toEqual(['observe', 'judge', 'gate', 'apply', 'done']);
  await expect(runCytokineTick({ ...ports, event })).rejects.toThrow('cytokine event not started');
  await expect(runCytokineTick({ ...ports, event: { ...event, eventId: 'unknown', dedupeKey: 'unknown', type: 'unknown' } })).rejects.toThrow('cytokine event not started');
  expect(applied).toBe(1);
}, 120_000);

test('first zero observation does not imply thirty prior minutes of zero', async () => {
  const cells: StemCell[] = Array.from({ length: 20 }, (_, i) => ({ id: `z${i}`, lineage: 'stem', host: 'fleet-1', hostClass: 'fleet', jobs: 0 }));
  let removed: readonly string[] = [];
  await runCytokineTick({ root: parent,
    observe: async () => ({ nowMs: 1_800_000, lastDemandMs: 0, zeroSinceMs: null, signals: { needs_merge: 0 }, cells, hostRoom: 0, budgetRoom: 0 }),
    apply: async plan => { removed = plan.shrink; },
  });
  expect(removed).toEqual([]);
}, 120_000);

test('supervisor graph clamps growth and refuses unmeasured room before execution', async () => {
  const cell: StemCell = { id: 'c0', lineage: 'stem', host: 'fleet-1', hostClass: 'fleet', jobs: 0 };
  for (const [hostRoom, budgetRoom, expected] of [[2, 19, 2], [19, 3, 3]] as const) {
    let grown = -1;
    await runCytokineTick({ root: parent,
      observe: async () => ({ nowMs: 0, lastDemandMs: null, signals: { needs_merge: 20 }, cells: [cell], hostRoom, budgetRoom }),
      apply: async plan => { grown = plan.spawn.reduce((sum, item) => sum + item.n, 0); },
    });
    expect(grown).toBe(expected);
  }
  let ran = false;
  await expect(runCytokineTick({ root: parent,
    observe: async () => ({ nowMs: 0, lastDemandMs: null, signals: { needs_merge: 20 }, cells: [cell], hostRoom: NaN, budgetRoom: 3 }),
    apply: async () => { ran = true; },
  })).rejects.toThrow();
  expect(ran).toBe(false);
}, 120_000);

test('supervisor refuses duplicate cell identities before a shrink can remove the minimum', async () => {
  const duplicate: StemCell = { id: 'same', lineage: 'stem', host: 'fleet-1', hostClass: 'fleet', jobs: 0 };
  let applied = false;
  await expect(runCytokineTick({ root: parent,
    observe: async () => ({ nowMs: 1_800_000, lastDemandMs: 0, signals: { needs_merge: 0 }, cells: [duplicate, duplicate], hostRoom: 0, budgetRoom: 0 }),
    apply: async () => { applied = true; },
  })).rejects.toThrow();
  expect(applied).toBe(false);
}, 120_000);

test('continuous zero demand holds until thirty minutes after the most recent nonzero signal', () => {
  const policy = loadStemPolicy();
  const cells = Array.from({ length: 20 }, (_, i) => ({ id: `c${i}`, lineage: 'stem', host: 'fleet-1', hostClass: 'fleet', jobs: 0 }));
  const base = { policy, cells, jobs: [], history: [] };
  let lastDemandMs = 0;
  let nowMs = 29 * 60_000;
  expect(planHematopoiesis({ ...base, signals: {}, nowMs, lastDemandMs }).targets.stem).toBe(20);
  nowMs += 1;
  lastDemandMs = nowMs;
  expect(planHematopoiesis({ ...base, signals: { needs_merge: 20 }, nowMs, lastDemandMs }).targets.stem).toBe(20);
  nowMs += 30 * 60_000 - 1;
  const before = planHematopoiesis({ ...base, signals: {}, nowMs, lastDemandMs });
  expect(before.targets.stem).toBe(20);
  expect(before.shrink).toEqual([]);
  const at = planHematopoiesis({ ...base, signals: {}, nowMs: nowMs + 1, lastDemandMs });
  expect(at.targets.stem).toBe(1);
  expect(at.shrink).toHaveLength(19);
});

test('shared host and budget room constrain growth across lineages', () => {
  const input = { policy: loadStemPolicy(), signals: { needs_merge: 2, browser_requests: 2 }, cells: [], jobs: [], history: [], nowMs: 0, lastDemandMs: 0 };
  expect(planHematopoiesis({ ...input, hostRoom: 3, budgetRoom: 10 }).spawn).toEqual([{ lineage: 'stem', n: 2 }, { lineage: 'browser', n: 1 }]);
  expect(planHematopoiesis({ ...input, hostRoom: 10, budgetRoom: 3 }).spawn).toEqual([{ lineage: 'stem', n: 2 }, { lineage: 'browser', n: 1 }]);
});
