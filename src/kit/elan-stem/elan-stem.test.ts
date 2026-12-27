import { expect, test } from 'bun:test';
import { readGraphFile } from '../../graph-v2/graph-document.js';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { lineageTarget, loadStemPolicy, planHematopoiesis, requestsFor, stemRepair, type StemCell } from './index.js';

const policy = loadStemPolicy();
const now = Date.UTC(2026, 11, 7, 12, 0);
const cell = (id: string, lineage = 'stem', jobs = 0, hostClass = 'fleet'): StemCell => ({ id, lineage, host: `${hostClass}-${id}`, hostClass, jobs });
const base = { policy, cells: [] as StemCell[], jobs: [], history: [], nowMs: now, lastDemandMs: now };

test('C1: per-lineage targets = clamp(min, ⌈Σ signal × weight⌉, max) from graphs/elans/hematopoiesis.yaml', () => {
  expect(Object.keys(policy.lineages)).toEqual(['stem', 'pwa-build', 'browser', 'sim']);
  expect(requestsFor(policy.lineages.stem!.weights, { needs_merge: 3, review_must_fix: 1 })).toBe(4); // 3×1 + ⌈1×0.5⌉ → ⌈3.5⌉
  const p = planHematopoiesis({ ...base, signals: { needs_merge: 3, browser_requests: 1 } });
  expect(p.targets).toEqual({ stem: 3, 'pwa-build': 0, browser: 1, sim: 0 });
  expect(p.spawn).toEqual([{ lineage: 'stem', n: 3 }, { lineage: 'browser', n: 1 }]);
  const big = planHematopoiesis({ ...base, signals: { needs_merge: 500 } });
  expect(big.targets.stem).toBe(policy.lineages.stem!.max);
});

test('E1: no demand for idle_zero_minutes → every lineage at its min (heavy lineages 0) · not yet idle → hold', () => {
  const cells = [cell('a'), cell('b'), cell('c'), cell('d', 'sim')];
  const idle = planHematopoiesis({ ...base, signals: {}, cells, lastDemandMs: now - policy.idleZeroMinutes * 60_000 });
  expect(idle.targets).toEqual({ stem: policy.lineages.stem!.min, 'pwa-build': 0, browser: 0, sim: 0 });
  expect(idle.shrink).toHaveLength(3 - policy.lineages.stem!.min + 1);
  const recent = planHematopoiesis({ ...base, signals: {}, cells, lastDemandMs: now - 60_000 });
  expect(recent.shrink).toEqual([]);
});

test('E2: a cell on a refuse_hosts host (hq) is refused and never differentiated', () => {
  const p = planHematopoiesis({ ...base, signals: { needs_merge: 1 }, cells: [cell('h', 'stem', 0, 'hq')], jobs: [{ recipe: 'smart-merge', input: '1@a' }] });
  expect(p.refuse.map((r) => r.cellId)).toEqual(['h']);
  expect(p.differentiate).toEqual([]);
  expect(p.waiting).toEqual([{ recipe: 'smart-merge', input: '1@a' }]);
  expect(planHematopoiesis({ ...base, signals: { needs_merge: 2 }, placeClass: 'hq' }).spawn).toEqual([]);
});

test('one job per cell · a recipe differentiates only an idle cell of its own lineage · a cell can take another recipe next', () => {
  const jobs = [{ recipe: 'smart-merge', input: '1@a' }, { recipe: 'stale-keeper', input: '2@b' }];
  const p = planHematopoiesis({ ...base, signals: { needs_merge: 1 }, cells: [cell('a'), cell('busy', 'stem', 1), cell('s', 'sim')], jobs });
  expect(p.differentiate).toEqual([{ cellId: 'a', recipe: 'smart-merge', input: '1@a' }]);
  expect(p.waiting).toEqual([{ recipe: 'stale-keeper', input: '2@b' }]);
  const next = planHematopoiesis({ ...base, signals: {}, cells: [cell('a')], jobs: [{ recipe: 'stale-keeper', input: '2@b' }] });
  expect(next.differentiate).toEqual([{ cellId: 'a', recipe: 'stale-keeper', input: '2@b' }]);
});

test('E3: the same recipe ⊕ input past runaway_max inside the window is refused (built-in supervisor)', () => {
  const history = Array.from({ length: policy.runawayMax }, (_, k) => ({ at: now - k * 60_000, recipe: 'smart-merge', input: '7@x' }));
  const p = planHematopoiesis({ ...base, signals: { needs_merge: 1 }, cells: [cell('a')], jobs: [{ recipe: 'smart-merge', input: '7@x' }], history });
  expect(p.differentiate).toEqual([]);
  expect(p.refuse[0]?.why).toContain('runaway');
  const old = history.map((h) => ({ ...h, at: now - (policy.runawayWindowMin + 1) * 60_000 }));
  expect(planHematopoiesis({ ...base, signals: {}, cells: [cell('a')], jobs: [{ recipe: 'smart-merge', input: '7@x' }], history: old }).differentiate).toHaveLength(1);
});

test('E5: hematopoiesis.yaml without pool.runaway_max fails closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'elan-stem-'));
  try {
    const raw = readGraphFile(fileURLToPath(new URL('../../../graphs/elans/hematopoiesis.yaml', import.meta.url)));
    delete raw.pool.runaway_max;
    const path = join(dir, 'h.yaml');
    writeFileSync(path, stringify(raw));
    expect(() => loadStemPolicy(path)).toThrow('pool.runaway_max');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('lineageTarget keeps the browser lineage rule (room · budget · ineligible keeps busy)', () => {
  const t = (over: Partial<Parameters<typeof lineageTarget>[0]>) => lineageTarget({ min: 0, max: 2, requests: 2, idleMinutes: 0, idleZeroMinutes: 30, count: 0, busy: 0, hostRoom: 9, budgetRoom: 9, eligible: true, ...over });
  expect(t({})).toEqual({ target: 2, grow: 2, cool: 0 });
  expect(t({ hostRoom: 1 }).grow).toBe(1);
  expect(t({ eligible: false, count: 2, busy: 1 })).toEqual({ target: 1, grow: 0, cool: 1 });
});

test('C3: repair_body stem records elan.stem.plan ⊕ cold-fallback and still runs the cold child · cold = no plan', async () => {
  const rows: Record<string, unknown>[] = [];
  const cold = async (car: { pr: number; head: string }) => ({ outcome: `cold ${car.pr}` });
  const stem = stemRepair(cold, { body: 'stem', policy: () => policy, cells: () => [], execPath: false, ledger: (r) => rows.push(r), now: () => now });
  expect(await stem({ pr: 43325, head: 'h1' })).toEqual({ outcome: 'cold 43325' });
  expect(rows.map((r) => [r.event, r.decision ?? r.reason])).toEqual([
    ['elan.stem.plan', 'no-warm-cell'], ['elan.stem.cold-fallback', 'no warm stem cell']]);
  expect(stemRepair(cold, { body: 'cold', policy: () => policy, cells: () => [], execPath: false, ledger: () => { throw new Error('no ledger'); }, now: () => now })).toBe(cold);
});

test('stemRepair: a policy error goes cold (plan-error) · runaway keys on the PR across heads · history keeps only the window', async () => {
  const rows: Record<string, unknown>[] = [];
  let t = now;
  const broken = stemRepair(async () => ({ outcome: 'merged' }), { body: 'stem', policy: () => { throw new Error('boom'); }, cells: () => [], execPath: false, ledger: (r) => rows.push(r), now: () => t });
  expect(await broken({ pr: 1, head: 'h' })).toEqual({ outcome: 'merged' });
  expect(rows.map((r) => r.event)).toEqual(['elan.stem.plan-error']);
  let cold = 0;
  const loop = stemRepair(async () => { cold++; return { outcome: 'conflict' }; }, { body: 'stem', policy: () => policy, cells: () => [], execPath: false, ledger: () => undefined, now: () => t });
  const outs: string[] = [];
  for (let k = 0; k < policy.runawayMax + 1; k++) outs.push((await loop({ pr: 7, head: `h${k}` })).outcome);
  expect(outs.at(-1)).toBe('refused');
  expect(cold).toBe(policy.runawayMax);
  t += (policy.runawayWindowMin + 1) * 60_000;
  expect((await loop({ pr: 7, head: 'later' })).outcome).toBe('conflict');
});
