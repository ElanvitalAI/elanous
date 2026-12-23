import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTrainSituations } from './adapt.js';
import { runLandTrain, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, staleReason, type Car, type StaleDivert } from './plan.js';
import { refusalWindow } from './refusals.js';

const source = readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8');
const refreshPolicy = parseLandTrainPolicy(source);
// The pre-refresh scenes below pin the old diversion (stale_action: divert) — the refresh scenes at the end run the shipped policy.
const policy = parseLandTrainPolicy(source.replace(/stale_action: refresh/, 'stale_action: divert'));
const refusalTable = parseTrainSituations(readFileSync(join(import.meta.dir, '../../../graphs/land/train-situations.yaml'), 'utf8')).refusals!;
const seed = 1207;
const zero = Date.UTC(2026, 11, 7, 5, 17);
const cars: Car[] = Array.from({ length: 12 }, (_, i) => ({
  pr: seed + i, head: String(seed + i), files: [`src/demo/${i}.test.ts`], changedLines: 80,
  priorRefusals: 0, receipt: 'GREEN',
}));
const [semantic, conflict, ownRed] = cars.map(c => c.pr);
const typeErr = JSON.stringify([['tsc', 1, ['TSC_ERR src/unchanged.ts(1,1): error TS2339: missing property']]]);
const facts = (behind: number, ageH = 1, conflict = false) => ({ base: 'base', behind, ageH, conflict });

async function scene(queue: Car[], enabled: boolean, overrides: Partial<NonNullable<TrainPorts['freshness']>> = {}, pol = policy) {
  let now = zero;
  let main = 0;
  const ledger: Record<string, unknown>[] = [];
  const diverts: StaleDivert[] = [];
  const pretsc: number[] = [];
  const predictor = { cars: {}, paths: {} };
  const ports: TrainPorts = {
    now: () => now,
    async main() { return String(main); },
    async build(main, cars) {
      const merged = cars.filter(c => c.pr !== conflict);
      return { commit: merged.length ? main + ' ⊕ ' + merged.map(c => c.head).join('+') : null, merged,
        conflicts: cars.filter(c => c.pr === conflict).map(car => ({ car, why: 'merge-tree conflict with main', withMain: true })) };
    },
    async check(_commit, _main, cars) {
      now += 1_000;
      return cars.some(c => c.pr === semantic || c.pr === ownRed)
        ? { verdict: 'red', detail: 'tsc red', signature: typeErr, failingFiles: ['src/unchanged.ts'] }
        : { verdict: 'green', detail: 'green' };
    },
    async land() { main++; return { landed: true, detail: 'landed', mergeSha: String(main) }; },
    ledger: e => ledger.push({ at: new Date(now).toISOString(), ...e }),
    predictor: () => predictor,
    ...(enabled ? { freshness: {
      async inspect(car) { return facts(car.pr < seed + 3 ? 200 : 0, 1, car.pr === conflict); },
      async pretsc(car) {
        pretsc.push(car.pr);
        return car.pr === ownRed ? { verdict: 'red', detail: 'merged TS2339' } : { verdict: 'green', detail: 'merged green' };
      },
      divert: (row) => { diverts.push(row); },
      ...overrides,
    } } : {}),
  };
  const root = mkdtempSync(join(tmpdir(), 'train-freshness-'));
  try {
    const result = await runLandTrain(queue, ports, pol, { root });
    expect(result.status).toBe('done');
    const checks = ledger.filter(e => e.event === 'train.check');
    return { result, ledger, checks, diverts, predictor, pretsc, ms: now - zero };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('freshness block is required', () => {
  const old = source.replace(/^freshness:\n(?:  .*\n)+/m, '');
  expect(() => parseLandTrainPolicy(old)).toThrow('land-train policy: freshness block required');
});

test('freshness limits are clamped and stale facts are classified', () => {
  const custom = source.replace(/max_behind: 150/, 'max_behind: 10.5')
    .replace(/pretsc_behind: 30/, 'pretsc_behind: 40')
    .replace(/pretsc_timeout_sec: 600/, 'pretsc_timeout_sec: -1');
  expect(parseLandTrainPolicy(custom).freshness)
    .toMatchObject({ maxBehind: 10, pretscBehind: 10, pretscTimeoutSec: 1 });
  expect(staleReason(facts(150, 6), policy.freshness)).toBeNull();
  expect(staleReason(facts(1, 7), policy.freshness)).toBe('age');
  expect(staleReason(facts(151), policy.freshness)).toBe('behind');
  expect(staleReason(facts(0, 1, true), policy.freshness)).toBe('conflict');
});

test('3 stale cars and 9 fresh cars on the same seeded queue', async () => {
  const before = await scene(cars, false);
  const after = await scene(cars, true);
  const summary = (s: typeof after) => `trains ${s.result.trains.length} · checks ${s.result.kpis.checks} · landed ${s.result.landed.length} · ${s.ms} virtual ms`;
  console.log(`[freshness] before: ${summary(before)} | after: ${summary(after)}`);
  expect(after.result.kpis.checks).toBeLessThan(before.result.kpis.checks);
  expect(after.result.landed.length).toBeGreaterThanOrEqual(before.result.landed.length);
  expect(after.result.landed.map(c => c.pr)).toEqual(cars.slice(3).map(c => c.pr));
  expect(after.checks.map(c => c.cars)).toEqual([cars.slice(3).map(c => c.pr)]);
  expect(after.diverts.map(r => [r.pr, r.behind, r.why])).toEqual([[semantic, 200, 'behind'], [conflict, 200, 'conflict'], [ownRed, 200, 'behind']]);
  expect(after.ledger.filter(e => e.event === 'train.stale-divert')).toHaveLength(3);
  expect(refusalWindow(after.ledger, zero, zero + after.ms + 1, refusalTable).total).toBe(0);
  expect([after.result.refused, after.result.culprits, after.result.sentBack]).toEqual([[], [], []]);
  expect(after.predictor).toEqual({ cars: {}, paths: {} });
});

test('pre-tsc at the threshold diverts author defects before any combined check', async () => {
  const s = await scene([cars[2]!], true, { async inspect() { return facts(30); } });
  expect(s.pretsc).toEqual([ownRed!]);
  expect(s.checks).toEqual([]);
  expect(s.diverts).toMatchObject([{ pr: ownRed, why: 'pretsc-red', behind: 30 }]);
});

test('solo TS2xxx with a green main probe routes directly to stale diversion or culprit', async () => {
  const stale = await scene([cars[0]!], true, { async inspect() { return facts(30); } });
  expect(stale.diverts).toMatchObject([{ pr: semantic, why: 'behind' }]);
  expect(stale.result.path).not.toContain('classify-red');
  expect(stale.result.sentBack).toEqual([]);
  expect(stale.result.culprits).toEqual([]);
  const fresh = await scene([cars[0]!], true, { async inspect() { return facts(29); } });
  expect(fresh.pretsc).toEqual([]);
  expect(fresh.result.culprits.map(c => c.pr)).toEqual([semantic!]);
  expect(fresh.result.sentBack).toEqual([]);
});

test('pre-tsc checks the main ⊕ car commit against main', async () => {
  const car = cars[2]!;
  const calls: string[][] = [];
  await scene([car], true, {
    async inspect() { return facts(30); },
    async pretsc(candidate, commit, main) {
      calls.push([candidate.head, commit, main]);
      return { verdict: 'green', detail: 'merged green' };
    },
  });
  expect(calls).toEqual([[car.head, '0 ⊕ ' + car.head, '0']]);
});

test('shipped policy refreshes behind / age cars instead of diverting them', () => {
  expect(refreshPolicy.freshness.staleAction).toBe('refresh');
  expect(() => parseLandTrainPolicy(source.replace(/stale_action: refresh/, 'stale_action: maybe'))).toThrow('freshness.stale_action');
  expect(parseLandTrainPolicy(source.replace(/^  stale_action: refresh\n/m, '')).freshness.staleAction).toBe('refresh');
  expect(parseLandTrainPolicy(source.replace(/stale_action: refresh/, 'stale_action: divert')).freshness.staleAction).toBe('divert');
});

// TRAIN-BEHIND-REFRESH (SMART-RECEIPT §4.6 · 12-07 18:38 1h: stale-divert 26 = conflict 12 · behind 10 · age 4): a car only behind main
// (#43325 245 · #43512 242) or old rides with its same receipt — the train merges main ⊕ car and pre-tsc checks it.
test('behind 245 and age-stale cars ride on the same receipt; conflict and pre-tsc red still divert', async () => {
  const behind = { ...cars[3]!, pr: 43325, head: 'h43325' };
  const old = { ...cars[4]!, pr: 43512, head: 'h43512' };
  const conflicted = { ...cars[1]! };
  const red = { ...cars[2]! };
  const inspect = async (car: Car) => car.pr === 43325 ? facts(245) : car.pr === 43512 ? facts(10, 9) : facts(200, 1, car.pr === conflict);
  const before = await scene([behind, old, conflicted, red], true, { inspect }, policy);
  const after = await scene([behind, old, conflicted, red], true, { inspect }, refreshPolicy);
  console.log(`[behind-refresh] before: landed ${before.result.landed.length} · diverted ${before.diverts.length} | after: landed ${after.result.landed.length} · diverted ${after.diverts.length}`);
  expect(before.diverts.map(r => [r.pr, r.why])).toEqual([[43325, 'behind'], [43512, 'age'], [conflict, 'conflict'], [ownRed, 'behind']]);
  expect(before.result.landed).toEqual([]);
  expect(after.result.landed.map(c => [c.pr, c.head])).toEqual([[43325, 'h43325'], [43512, 'h43512']]); // the same heads — no new head, so the same receipt
  expect(after.diverts.map(r => [r.pr, r.why])).toEqual([[conflict, 'conflict'], [ownRed, 'pretsc-red']]);
  expect(after.pretsc).toEqual([43325, 43512, ownRed]);
  expect(after.ledger.filter(e => e.event === 'train.stale-refresh').map(e => [e.pr, e.why])).toEqual([[43325, 'behind'], [43512, 'age'], [ownRed, 'behind']]);
});

// UNMEASURED-DOES-NOT-HOLD: the hold is the switched-off way now · the shipped way is land/UNMEASURED-DOES-NOT-HOLD-PRE-CHECK-TIMEOUT.
test('with unmeasured_lands off, a refreshed car whose pre-tsc is unmeasured holds (transport)', async () => {
  const s = await scene([cars[3]!], true, { async inspect() { return facts(245); }, async pretsc() { return { verdict: 'unmeasured', detail: 'host gone' }; } }, { ...refreshPolicy, check: { ...refreshPolicy.check, unmeasuredLands: false } });
  expect(s.result.landed).toEqual([]);
  expect(s.diverts).toEqual([]);
  expect(s.result.sentBack.map(b => b.pr)).toEqual([cars[3]!.pr]);
});
