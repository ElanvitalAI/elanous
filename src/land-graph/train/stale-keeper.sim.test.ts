// STALE-KEEPER (SMART-RECEIPT §4.6 a · 대표 12-08 16:4x «헤드가 오래되었다고 자동으로 열차에서 빠지는 문제 · 고속 개발이라 헤드는 언제든
// 낡는다»): freshness is measured as main commits since the car's base that touched the car's OWN files — not the whole behind count.
// Scenes: #43325 (245 behind · touch 0) boards with no pre-tsc · a car whose files main touched 3× is stale (refresh → pre-tsc) ·
// pre-tsc red still diverts · an unmeasured touch falls back to the behind / age axis · the knob is policy YAML (clamped).
import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from './body.js';
import { parseLandTrainPolicy, staleReason, type Car, type FreshnessFacts, type LandTrainPolicy, type StaleDivert } from './plan.js';

const source = readFileSync(join(import.meta.dir, '../../../graphs/policies/land-train.yaml'), 'utf8');
const shipped = parseLandTrainPolicy(source);
const touchOff = parseLandTrainPolicy(source.replace(/^  touch_commits: .*\n/m, ''));
const zero = Date.UTC(2026, 11, 8, 7, 40);
const car = (pr: number, files = [`src/demo/${pr}.ts`]): Car => ({ pr, head: `h${pr}`, files, changedLines: 60, priorRefusals: 0, receipt: 'GREEN' });

async function scene(queue: Car[], facts: (c: Car) => FreshnessFacts, pol: LandTrainPolicy, red: ReadonlySet<number> = new Set()) {
  let now = zero;
  const ledger: Record<string, unknown>[] = [];
  const diverts: StaleDivert[] = [];
  const pretsc: number[] = [];
  const ports: TrainPorts = {
    now: () => now,
    async main() { return 'm0'; },
    async build(main, cars) { return { commit: `${main}+${cars.map((c) => c.head).join('+')}`, merged: [...cars], conflicts: [] }; },
    async check() { now += 1_000; return { verdict: 'green', detail: 'green' }; },
    async land() { return { landed: true, detail: 'landed' }; },
    ledger: (e) => ledger.push(e),
    predictor: () => ({ cars: {}, paths: {} }),
    freshness: {
      async inspect(c) { return facts(c); },
      async pretsc(c) { pretsc.push(c.pr); now += 130_000; return red.has(c.pr) ? { verdict: 'red', detail: 'merged TS2339' } : { verdict: 'green', detail: 'merged green' }; },
      divert: (row) => { diverts.push(row); },
    },
  };
  const root = mkdtempSync(join(tmpdir(), 'stale-keeper-'));
  try {
    const result = await runLandTrain(queue, ports, pol, { root });
    expect(result.status).toBe('done');
    return { result, ledger, diverts, pretsc, ms: now - zero };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

test('policy: touch_commits ships 0 · omitted = the old axis · clamped at 0', () => {
  expect(shipped.freshness.touchCommits).toBe(0);
  expect(touchOff.freshness.touchCommits).toBeUndefined();
  expect(parseLandTrainPolicy(source.replace(/touch_commits: 0/, 'touch_commits: -4')).freshness.touchCommits).toBe(0);
  expect(() => parseLandTrainPolicy(source.replace(/touch_commits: 0/, 'touch_commits: many'))).toThrow('freshness.touch_commits');
});

test('staleReason: the touch axis decides when measured · unmeasured falls back to behind / age', () => {
  const f = (behind: number, touched?: number, ageH = 1): FreshnessFacts => ({ base: 'b', behind, ageH, conflict: false, ...(touched !== undefined ? { touched } : {}) });
  expect(staleReason(f(400, 0), shipped.freshness)).toBeNull();
  expect(staleReason(f(400, 0, 30), shipped.freshness)).toBeNull();
  expect(staleReason(f(3, 1), shipped.freshness)).toBe('behind');
  expect(staleReason(f(400), shipped.freshness)).toBe('behind');
  expect(staleReason(f(400, 0), touchOff.freshness)).toBe('behind');
  expect(staleReason({ ...f(400, 0), conflict: true }, shipped.freshness)).toBe('conflict');
});

// 12-07 큐: #43325 245 뒤 · #43512 242 뒤 · 둘 다 자기 파일을 main 이 건드리지 않음 · #43598 은 main 이 자기 파일을 3번 건드림(자체 결함 red)
test('245 behind with touch 0 boards without a pre-tsc; a car main touched 3× refreshes and its pre-tsc red diverts', async () => {
  const queue = [car(43325), car(43512), car(43598)];
  const facts = (c: Car): FreshnessFacts => c.pr === 43598 ? { base: 'b', behind: 40, ageH: 2, conflict: false, touched: 3 } : { base: 'b', behind: c.pr === 43325 ? 245 : 242, ageH: 9, conflict: false, touched: 0 };
  const before = await scene(queue, facts, touchOff, new Set([43598]));
  const after = await scene(queue, facts, shipped, new Set([43598]));
  console.log(`[stale-keeper] before: pre-tsc ${before.pretsc.length} · landed ${before.result.landed.length} · ${before.ms} ms | after: pre-tsc ${after.pretsc.length} · landed ${after.result.landed.length} · ${after.ms} ms`);
  expect(before.pretsc).toEqual([43325, 43512, 43598]);
  expect(after.pretsc).toEqual([43598]);
  expect(after.result.landed.map((l) => [l.pr, l.head])).toEqual([[43325, 'h43325'], [43512, 'h43512']]);
  expect(after.diverts.map((d) => [d.pr, d.why, d.touched])).toEqual([[43598, 'pretsc-red', 3]]);
  expect(after.ledger.filter((e) => e.event === 'train.stale-keeper-fresh').map((e) => [e.pr, e.touched])).toEqual([[43325, 0], [43512, 0]]);
  expect(after.ledger.filter((e) => e.event === 'train.stale-refresh').map((e) => [e.pr, e.touched])).toEqual([[43598, 3]]);
  expect(after.ms).toBeLessThan(before.ms);
});

test('edge: unmeasured files (touch absent) keep the behind axis — a 245-behind car still pre-tscs', async () => {
  const s = await scene([car(43700)], () => ({ base: 'b', behind: 245, ageH: 1, conflict: false }), shipped);
  expect(s.pretsc).toEqual([43700]);
  expect(s.result.landed.map((l) => l.pr)).toEqual([43700]);
});
