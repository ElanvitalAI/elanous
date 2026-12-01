// SIM-WORLD smart-merge · LAND-BATCH-TRAIN — one land tick as a batch train (src/self-implement/land-batch-train.ts) over the
// real merge-train parts (planTrain · runTrain bisect). Ports are fakes: integrate = a deterministic merge commit of the group,
// gate = a verdict table, land = an append to the landing ledger of the scene.
//   LBT-FOUR-READY — four ready PRs with disjoint files → one batch · ONE gate on the merged result · landed in input order.
//   LBT-BISECT     — the same four, one culprit fails the gate → bisect finds it · the other three land in order · culprit not.
//   LBT-EXCLUDE    — review-pending and HOLD PRs ride neither the batch nor the serial lane · a serial pin lands alone with its
//                    own gate first · a file-overlapping PR is deferred to the next tick.
// Seeds rotate which PR is the culprit / which numbers the PRs carry. Expected values are literals per seed.
import { runLandBatchTrain, type LandBatchCandidate } from '../../../self-implement/land-batch-train.js';
import type { TrainObservation } from '../../../self-implement/merge-train.js';
import type { SimWorldScenario, SimWorldScenarioContext, SimWorldScenarioOutcome } from '../types.js';

const fail = (reason: string, diff: string): SimWorldScenarioOutcome => ({ ok: false, reason, diff });
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const head = (n: number): string => n.toString(16).padStart(40, '0');
const pr = (n: number, files: string[], extra: Partial<LandBatchCandidate> = {}): LandBatchCandidate => ({ number: n, head: head(n), files, ...extra });

function world(ctx: SimWorldScenarioContext, failing: ReadonlySet<number> = new Set()) {
  const gates: number[][] = []; const landed: number[] = []; const observed: TrainObservation[] = [];
  const ports = {
    integrate: (group: readonly { number: number }[]) => ({ commitSha: head(group.reduce((a, g) => a * 31 + g.number, 7) % 0xffffff), conflicts: [] }),
    gate: (_sha: string, numbers: number[]) => { gates.push([...numbers]); return numbers.some(n => failing.has(n)) ? 'fail' as const : 'pass' as const; },
    land: (p: LandBatchCandidate) => { landed.push(p.number); return true; },
    observe: (o: TrainObservation) => { observed.push(o); ctx.recorder.event('lbt:train-verdict', { batch: o.batch, gatesRun: o.gatesRun, passed: o.passed, culprits: o.culprits }); },
  };
  return { ports, gates, landed, observed };
}

// 출처: 내부 문서 `RFC-train-manager-loop-agent` — 열차 = 비슷한 테마 3~4개(묶음 상한 4)
const batchPolicy = { maxBatch: 4 };

export const landBatchTrainScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LBT-FOUR-READY',
    title: 'four ready PRs with disjoint files → one batch · one gate on the merged result · landed in input order',
    async run(ctx) {
      const base = 100 * ctx.seed;
      const prs = [1, 2, 3, 4].map(i => pr(base + i, [`src/feature-${ctx.seed}-${i}.ts`]));
      const w = world(ctx);
      const r = await runLandBatchTrain(prs, w.ports, batchPolicy);
      const want = prs.map(p => p.number);
      ctx.recorder.event('lbt:four-ready', { seed: ctx.seed, engine: ctx.engine, gates: w.gates, landed: w.landed });
      return same(r.batch, want) && same(w.gates, [want]) && r.gatesRun === 1 && same(w.landed, want) && r.landed.every(l => l.landed && l.lane === 'batch')
        ? { ok: true } : fail('four-ready', JSON.stringify({ batch: r.batch, gates: w.gates, landed: w.landed }));
    },
  },
  {
    id: 'LBT-BISECT',
    title: 'one culprit fails the merged gate → bisect isolates it · the other three land in input order · the culprit does not',
    async run(ctx) {
      const base = 100 * ctx.seed;
      const prs = [1, 2, 3, 4].map(i => pr(base + i, [`src/feature-${ctx.seed}-${i}.ts`]));
      const culprit = prs[(ctx.seed - 1) % prs.length]!.number;
      const w = world(ctx, new Set([culprit]));
      const r = await runLandBatchTrain(prs, w.ports, batchPolicy);
      const all = prs.map(p => p.number);
      const halves = [all.slice(0, 2), all.slice(2)];
      const culpritHalf = halves.find(h => h.includes(culprit))!;
      // the merged gate fails → each half is gated → the failing half splits to singles
      const wantGates = [all, ...halves.flatMap(h => (h === culpritHalf ? [h, ...h.map(n => [n])] : [h]))];
      const wantLanded = all.filter(n => n !== culprit);
      const verdictOf = (n: number) => r.verdicts.find(v => v.number === n)?.verdict;
      ctx.recorder.event('lbt:bisect', { seed: ctx.seed, engine: ctx.engine, culprit, gates: w.gates, landed: w.landed });
      return same(w.gates, wantGates) && verdictOf(culprit) === 'fail' && same(w.landed, wantLanded) && !w.landed.includes(culprit)
        && w.observed.length === 1 && same(w.observed[0]!.culprits, [culprit])
        ? { ok: true } : fail('bisect', JSON.stringify({ culprit, gates: w.gates, wantGates, landed: w.landed, verdicts: r.verdicts }));
    },
  },
  {
    id: 'LBT-EXCLUDE',
    title: 'review-pending and HOLD ride neither lane · a serial pin lands alone with its own gate first · an overlapping PR waits',
    async run(ctx) {
      const base = 100 * ctx.seed;
      const shared = `src/hot-${ctx.seed}.ts`;
      const prs = [
        pr(base + 1, [shared]), pr(base + 2, [`src/b-${ctx.seed}.ts`], { reviewPending: true }), pr(base + 3, [`src/c-${ctx.seed}.ts`]),
        pr(base + 4, [`src/d-${ctx.seed}.ts`], { hold: true }), pr(base + 5, [`src/gen-${ctx.seed}.md`], { serialPin: true }),
        pr(base + 6, [shared, `src/f-${ctx.seed}.ts`]), pr(base + 7, [`src/g-${ctx.seed}.ts`]),
      ];
      const w = world(ctx);
      const r = await runLandBatchTrain(prs, w.ports, batchPolicy);
      const want = {
        excluded: [{ number: base + 2, reason: 'review-pending' }, { number: base + 4, reason: 'hold' }],
        serial: [base + 5], batch: [base + 1, base + 3, base + 7],
        deferred: [{ number: base + 6, reason: 'overlap', with: [base + 1] }],
        gates: [[base + 5], [base + 1, base + 3, base + 7]],
        landed: [base + 5, base + 1, base + 3, base + 7],
      };
      const got = { excluded: r.excluded, serial: r.serial, batch: r.batch, deferred: r.deferred, gates: w.gates, landed: w.landed };
      ctx.recorder.event('lbt:exclude', { seed: ctx.seed, engine: ctx.engine, ...got });
      const lanes = r.landed.map(l => l.lane);
      return same(got, want) && same(lanes, ['serial', 'batch', 'batch', 'batch'])
        ? { ok: true } : fail('exclude', JSON.stringify({ got, want, lanes }));
    },
  },
];
