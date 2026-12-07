import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { carClass, carRisk, composeTrain, isolateRed, parseLandTrainPolicy, trainKpis, trainSkipsIsolation, type Car } from './plan.js';

const POLICY_SRC = `schema: 1
freshness: { max_behind: 10, max_base_age_h: 1, pretsc_behind: 2, pretsc_hosts: '', pretsc_timeout_sec: 3, stale_action: refresh }
train: { max_cars: 4, target_green: 0.8, receipt_max_age_min: 90 }
risk: { base_green: 0.98, floor: 0.3, ceil: 0.99, per_100_changed_lines: 0.01, hub_touch: 0.15, per_prior_refusal: 0.05, per_path_refusal: 0.04, hub_paths: [package.json], hub_suffixes: [.d.ts] }
isolate: { max_ejects: 2 }
check: { tsc_hosts: '', timeout_sec: 60, shards: [ratchet, tsc, isolation] }
intake: { workers: 2, window: 20, idle_sec: 30, hold_backoff_sec: 600, card_after_holds: 3 }
classes:
  scene: { max_cars: 6, skip_isolation: true, base_green: 0.995, pattern: '(\\.test\\.ts|\\.md)$|^src/ux-sim/' }
  hub: { max_cars: 1, pattern: 'graph-runner/runner\\.ts' }
`;
const policy = parseLandTrainPolicy(POLICY_SRC);
const car = (pr: number, files: string[] | null, extra: Partial<Car> = {}): Car => ({ pr, head: String(pr).padStart(40, '0'), files, changedLines: 10, priorRefusals: 0, receipt: `r/${pr}`, ...extra });

describe('policy', () => {
  test('the repo policy parses', () => {
    const p = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8'));
    expect(p.train.maxCars).toBe(8);
    expect(p.isolate.maxEjects).toBe(2);
    expect([p.classes.scene.maxCars, p.classes.hub.maxCars]).toEqual([12, 1]);
    expect(p.classes.scene.pattern.test('src/ux-sim/sim-world/land/x.ts')).toBe(true);
    expect(p.classes.scene.pattern.test('src/simple/x.ts')).toBe(false);
    expect(p.classes.hub.pattern.test('src/graph-runner/runner.ts')).toBe(true);
  });
  test('a missing number is refused by name', () => {
    expect(() => parseLandTrainPolicy(POLICY_SRC.replace('max_cars: 4', 'max_cars: null'))).toThrow('train.max_cars');
  });
});

describe('carRisk', () => {
  test('a small GREEN PR is base_green; hub touch, size and refusals lower it; floor holds', () => {
    expect(carRisk(car(1, ['src/a.ts']), policy)).toBe(0.98);
    expect(carRisk(car(2, ['package.json']), policy)).toBe(0.83);
    expect(carRisk(car(3, ['src/a.ts'], { changedLines: 350, priorRefusals: 2 }), policy)).toBe(0.85);
    expect(carRisk(car(4, ['x.d.ts'], { priorRefusals: 20 }), policy)).toBe(0.3);
  });
});

describe('composeTrain', () => {
  test('non-overlapping cars ride together up to max_cars, in queue order', () => {
    const r = composeTrain([1, 2, 3, 4, 5].map((n) => car(n, [`src/${n}.ts`])), policy);
    expect(r.train.map((c) => c.pr)).toEqual([1, 2, 3, 4]);
    expect(r.pGreen).toBe(0.922);
  });
  test('an overlapping car waits (planTrain overlap) · a hub car waits (class)', () => {
    const r = composeTrain([car(1, ['a.ts']), car(2, ['a.ts']), car(3, ['package.json'], { priorRefusals: 1 }), car(4, ['b.ts'])], policy);
    expect(r.train.map((c) => c.pr)).toEqual([1, 4]);
    expect(r.deferred).toEqual([{ pr: 2, reason: 'overlap', with: [1] }, { pr: 3, reason: 'class' }]);
  });
  test('a car that would drop Π p below target waits (size)', () => {
    const r = composeTrain([car(1, ['a.ts'], { changedLines: 900 }), car(2, ['b.ts'], { changedLines: 900 }), car(3, ['c.ts'])], policy);
    expect(r.train.map((c) => c.pr)).toEqual([1, 3]);
    expect(r.deferred).toEqual([{ pr: 2, reason: 'size' }]);
  });
  test('a high-risk car first in the queue rides alone', () => {
    const r = composeTrain([car(9, ['package.json'], { priorRefusals: 3 }), car(10, ['c.ts'])], policy);
    expect(r.train.map((c) => c.pr)).toEqual([9]);
  });
});

describe('car classes', () => {
  test('scene = every file a test/scene/doc · hub = a hub file · normal otherwise', () => {
    expect(carClass(car(1, ['src/a.test.ts', 'docs/x.md']), policy)).toBe('scene');
    expect(carClass(car(2, ['src/a.test.ts', 'src/a.ts']), policy)).toBe('normal');
    expect(carClass(car(3, ['src/graph-runner/runner.ts']), policy)).toBe('hub');
    expect(carClass(car(4, null), policy)).toBe('normal');
  });
  test('a scene train rides past max_cars up to the scene cap, takes only scene cars, and skips isolation', () => {
    const q = [1, 2, 3, 4, 5, 6, 7].map((n) => car(n, [`src/ux-sim/s${n}.ts`]));
    q.splice(2, 0, car(50, ['src/real.ts']));
    const r = composeTrain(q, policy);
    expect(r.cls).toBe('scene');
    expect(r.train.map((c) => c.pr)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(r.deferred).toContainEqual({ pr: 50, reason: 'class' });
    expect(trainSkipsIsolation(r.train, policy)).toBe(true);
    expect(trainSkipsIsolation([...r.train, car(50, ['src/real.ts'])], policy)).toBe(false);
  });
  test('a hub car rides alone — first in the queue or not', () => {
    expect(composeTrain([car(1, ['src/graph-runner/runner.ts']), car(2, ['b.ts'])], policy).train.map((c) => c.pr)).toEqual([1]);
    const r = composeTrain([car(1, ['a.ts']), car(2, ['package.json']), car(3, ['b.ts'])], policy);
    expect(r.train.map((c) => c.pr)).toEqual([1, 3]);
    expect(r.deferred).toContainEqual({ pr: 2, reason: 'class' });
  });
});

describe('isolateRed', () => {
  test('one car = culprit', () => {
    expect(isolateRed({ cars: [car(1, ['a.ts'])], ejects: 0 }, policy)).toMatchObject({ how: 'culprit', next: [] });
  });
  test('a risk signal ejects the riskiest car: the rest first, then it alone', () => {
    const r = isolateRed({ cars: [car(1, ['a.ts']), car(2, ['b.ts'], { changedLines: 300 }), car(3, ['c.ts'])], ejects: 0 }, policy);
    expect(r.how).toBe('eject');
    expect(r.next.map((p) => p.cars.map((c) => c.pr))).toEqual([[1, 3], [2]]);
  });
  test('equal risk or spent ejects → halves in queue order', () => {
    const cars = [1, 2, 3, 4, 5].map((n) => car(n, [`${n}.ts`]));
    expect(isolateRed({ cars, ejects: 0 }, policy).next.map((p) => p.cars.map((c) => c.pr))).toEqual([[1, 2, 3], [4, 5]]);
    const risky = [car(1, ['a.ts']), car(2, ['b.ts'], { changedLines: 300 })];
    expect(isolateRed({ cars: risky, ejects: 2 }, policy).how).toBe('halve');
  });
});

test('trainKpis', () => {
  expect(trainKpis({ checks: 4, greenChecks: 3, landed: 9, startedAt: 0, endedAt: 1_800_000 })).toEqual({
    checks: 4, landed: 9, checksPerLanding: 0.44, wastedChecks: 1, greenRate: 0.75, landingsPerHour: 18,
  });
});
