// TRAIN-BATCH-COMPOSE scenes (OP 12-08 18:55 KST 실측 — HQ 열차 원장 12h: compose 137 중 1칸 96 · 70% · 착지 ~10/h 인데 pregate GREEN
// 48–86/h). The REAL composeTrain / pickTrain / graph run over the SHIPPED land-train.yaml («after») and the same file with the
// TRAIN-BATCH-COMPOSE keys removed («before» = the old Π-only rule · scene-led trains refuse normal cars). No shadow mode: the
// shipped policy is what the next serve reads. The synthetic queue = 10 GREEN cars whose p mirror the 12-08 ledger (a scene car at
// the head · cars with 1 land refusal ⊕ 2–5 path refusals at p .78–.85 · one hub · one car at p .71 like culprit #44056 @ .66).
//   ① RED→GREEN: 10 cars need 6 trains before (1.67 cars/train) · 4 after (2.50: a 6-car train · the next normal pair · hub · risky solo)
//   ② a scene car at the head no longer turns every normal car away (class) — the mixed train is normal: cap 8 · isolation on
//   ③ safety: a RED car inside the 6-car train → the real graph lands the other 5 and names only the culprit
//   ④ safety: a hub car and a car below solo_below still ride alone · a short supervisor cap (max_cars 2) beats the floor
//   ⑤ pickTrain (serve) takes 6 · the real graph run (body compose ⊕ predictor port) checks those 6 as one train (before: 1 · 3 · 2)
import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runLandTrain, type TrainPorts } from './body.js';
import { carRisk, composeTrain, parseLandTrainPolicy, trainSkipsIsolation, type Car, type LandTrainPolicy } from './plan.js';
import { pickTrain, type QueueLine, type QueueStore, type ServeDeps } from './queue.js';

const ROOT = resolve(import.meta.dir, '../../..');
const SRC = readFileSync(join(ROOT, 'graphs/policies/land-train.yaml'), 'utf8');
const AFTER = parseLandTrainPolicy(SRC);
// «before»: the same shipped file without the TRAIN-BATCH-COMPOSE keys (what main ran until this change)
const BEFORE = parseLandTrainPolicy(SRC.replace(/^\s+(min_cars|min_cars_backlog|solo_below|rides_with_normal):.*$/gmu, ''));

const sha = (n: number) => n.toString(16).padStart(40, '0');
const car = (pr: number, files: string[], extra: Partial<Car> = {}): Car =>
  ({ pr, head: sha(pr), files, changedLines: 40, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}-sim`, ...extra });

/** 10 GREEN cars · p as the 12-08 ledger saw them (comments = shipped risk numbers). */
const QUEUE: Car[] = [
  car(1, ['src/ux-sim/sim-world/a/a.sim.test.ts']),                         // scene .995 (at the head: the old rule made it a scene-only train)
  car(2, ['src/desktop/rail.ts'], { priorRefusals: 1, pathRefusals: 2 }),  // .85  (#44158 .839)
  car(3, ['src/kit/b.ts']),                                                 // .98
  car(4, ['src/kit/c.ts'], { changedLines: 250 }),                          // .974
  car(5, ['src/kit/d.ts'], { priorRefusals: 1, pathRefusals: 1 }),          // .89  (#43552 .892)
  car(6, ['src/kit/e.ts'], { changedLines: 120 }),                          // .977
  car(7, ['src/kit/f.ts'], { pathRefusals: 1 }),                            // .94
  car(8, ['src/kit/g.ts'], { pathRefusals: 5 }),                            // .78  (#44169 .78)
  car(9, ['src/land-graph/x.ts']),                                          // hub (#44189 · rides alone)
  car(10, ['src/kit/h.ts'], { priorRefusals: 1, pathRefusals: 5 }),         // .73  (below solo_below)
];

/** body.ts composeFrom: compose until the run's cars are all aboard some train. */
function drain(queue: readonly Car[], policy: LandTrainPolicy): number[][] {
  let rest = [...queue]; const trains: number[][] = [];
  while (rest.length) {
    const { train } = composeTrain(rest, policy);
    trains.push(train.map((c) => c.pr));
    const aboard = new Set(train.map((c) => c.pr)); rest = rest.filter((c) => !aboard.has(c.pr));
  }
  return trains;
}

describe('TRAIN-BATCH-COMPOSE (shipped policy · real composeTrain)', () => {
  test('the shipped keys parse · absent keys keep the old rule', () => {
    expect([AFTER.train.minCars, AFTER.train.minCarsBacklog, AFTER.train.soloBelow, AFTER.classes.scene.ridesWithNormal]).toEqual([6, 2, 0.75, true]);
    expect([BEFORE.train.minCars, BEFORE.train.soloBelow, BEFORE.classes.scene.ridesWithNormal]).toEqual([undefined, undefined, false]);
    expect(QUEUE.map((c) => carRisk(c, AFTER))).toEqual([0.99, 0.85, 0.98, 0.974, 0.89, 0.977, 0.94, 0.78, 0.83, 0.73]);
  });

  test('① RED→GREEN: 10 GREEN cars — 6 trains before · 4 after', () => {
    const before = drain(QUEUE, BEFORE);
    const after = drain(QUEUE, AFTER);
    console.log(`[batch-compose ①] before: trains ${before.length} ${JSON.stringify(before)} · cars/train ${(10 / before.length).toFixed(2)} | after: trains ${after.length} ${JSON.stringify(after)} · cars/train ${(10 / after.length).toFixed(2)}`);
    expect(before).toEqual([[1], [2, 3, 4], [5, 6, 7], [8], [9], [10]]);
    expect(after).toEqual([[1, 2, 3, 4, 5, 6], [7, 8], [9], [10]]);
  });

  test('② a scene car at the head takes normal cars — the mixed train is normal (cap 8 · isolation on)', () => {
    const q = [car(21, ['docs/a.md']), ...[22, 23, 24].map((n) => car(n, [`src/k${n}.ts`]))];
    const b = composeTrain(q, BEFORE); const a = composeTrain(q, AFTER);
    expect([b.train.map((c) => c.pr), b.deferred.map((d) => d.reason)]).toEqual([[21], ['class', 'class', 'class']]);
    expect([a.train.map((c) => c.pr), a.cls, trainSkipsIsolation(a.train, AFTER)]).toEqual([[21, 22, 23, 24], 'normal', false]);
    // an all-scene train keeps its own long cap and skips isolation
    const scenes = Array.from({ length: 12 }, (_, i) => car(30 + i, [`src/ux-sim/s${i}.sim.test.ts`]));
    const s = composeTrain(scenes, AFTER);
    expect([s.train.length, s.cls, trainSkipsIsolation(s.train, AFTER)]).toEqual([12, 'scene', true]);
    // #44286 r1: a normal car that does NOT board (below solo_below) leaves the scene train its scene class and cap (12, not 8)
    const mixed = [...scenes.slice(0, 6), car(60, ['src/kit/risky.ts'], { priorRefusals: 1, pathRefusals: 5 }), ...scenes.slice(6)];
    const m = composeTrain(mixed, AFTER);
    expect([m.train.length, m.cls, m.deferred]).toEqual([12, 'scene', [{ pr: 60, reason: 'size' }]]);
  });

  test('④ a hub car and a car below solo_below ride alone · the supervisor cap beats the floor', () => {
    expect(composeTrain([QUEUE[9]!, QUEUE[2]!, QUEUE[3]!], AFTER).train.map((c) => c.pr)).toEqual([10]);
    expect(composeTrain([QUEUE[8]!, QUEUE[2]!, QUEUE[3]!], AFTER).train.map((c) => c.pr)).toEqual([9]);
    const capped: LandTrainPolicy = { ...AFTER, train: { ...AFTER.train, maxCars: 2 } }; // main-red-spike / flaky-spike knob
    expect(composeTrain(QUEUE.slice(1), capped).train.map((c) => c.pr)).toEqual([2, 3]);
  });
});

/** red iff the bad car rides · land always succeeds (main moves) */
function world(bad: ReadonlySet<number>) {
  let main = 1; let clock = Date.parse('2026-12-08T10:00:00Z');
  const checks: number[][] = []; const lands: number[] = [];
  const ports: TrainPorts = {
    async main() { return sha(0xa000 + main); },
    async build(_m, cars) { return { commit: sha(0xb000 + checks.length), merged: [...cars], conflicts: [] }; },
    async check(_c, _m, cars) {
      checks.push(cars.map((c) => c.pr)); clock += 5 * 60_000;
      const b = cars.find((c) => bad.has(c.pr));
      return b ? { verdict: 'red', detail: `RATCHET_TEST + src/kit/b.ts numeric-bound in #${b.pr}`, signature: `ratchet:${b.pr}`, failingFiles: b.files ?? [] } : { verdict: 'green', detail: 'sim green', signature: '' };
    },
    async land(c) { lands.push(c.pr); main++; clock += 60_000; return { landed: true, detail: 'sim land', mergeSha: sha(0xa000 + main) }; },
    now: () => clock,
    ledger: () => {},
  };
  return { ports, checks, lands };
}

describe('TRAIN-BATCH-COMPOSE safety (real graph)', () => {
  test('③ a RED car inside the 6-car train → only it is the culprit · the other 5 land', async () => {
    const root = mkdtempSync(join(tmpdir(), 'train-batch-compose-'));
    try {
      const w = world(new Set([3]));
      const res = await runLandTrain(QUEUE.slice(0, 6), w.ports, AFTER, { root });
      console.log(`[batch-compose ③] checks ${JSON.stringify(w.checks)} · landed ${JSON.stringify(w.lands)} · culprits ${JSON.stringify(res.culprits.map((c) => c.pr))}`);
      expect([res.status, w.checks[0], [...w.lands].sort((a, b) => a - b), res.culprits.map((c) => c.pr)]).toEqual(['done', [1, 2, 3, 4, 5, 6], [1, 2, 4, 5, 6], [3]]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe('TRAIN-BATCH-COMPOSE serve pick', () => {
  test('⑤ pickTrain boards the same 6 the graph keeps (no body re-split)', async () => {
    let lines: QueueLine[] = QUEUE.map((c) => ({ pr: c.pr, note: 'GREEN' }));
    const queue: QueueStore = { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (b) => { lines = [...b, ...lines]; } } as QueueStore;
    const byPr = new Map(QUEUE.map((c) => [c.pr, c]));
    const deps = { queue, resolve: async (prs: number[]) => ({ cars: prs.map((n) => byPr.get(n)!), skipped: [] }), ledger: () => {} } as unknown as ServeDeps;
    const picked = await pickTrain(deps, AFTER, new Set(), new Set());
    const old = await pickTrain({ ...deps, queue: { ...queue, read: () => QUEUE.map((c) => ({ pr: c.pr, note: 'GREEN' })), take: () => {} } } as ServeDeps, BEFORE, new Set(), new Set());
    expect([old.map((c) => c.pr), picked.map((c) => c.pr)]).toEqual([[1], [1, 2, 3, 4, 5, 6]]);
    // #44286 r1: the REAL graph run (body compose with the predictor port) checks the picked 6 as ONE train — before: re-split serially
    const predictor = { cars: {}, paths: { 'src/desktop/rail.ts': 2, 'src/kit/d.ts': 1, 'src/kit/f.ts': 1, 'src/kit/g.ts': 5, 'src/kit/h.ts': 5 } };
    const body = async (cars: Car[], policy: LandTrainPolicy) => {
      const root = mkdtempSync(join(tmpdir(), 'train-batch-compose-'));
      try { const w = world(new Set()); w.ports.predictor = () => predictor; await runLandTrain(cars, w.ports, policy, { root }); return w.checks; }
      finally { rmSync(root, { recursive: true, force: true }); }
    };
    const strip = (c: Car): Car => ({ ...c, pathRefusals: 0 }); // the pick has no predictor · the body port supplies it
    expect(await body(picked.map(strip), AFTER)).toEqual([[1, 2, 3, 4, 5, 6]]);
    expect(await body(picked.map(strip), BEFORE)).toEqual([[1], [2, 3, 4], [5, 6]]);
  });
});
