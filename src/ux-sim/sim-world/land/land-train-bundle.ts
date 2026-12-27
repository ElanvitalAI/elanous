// LAND-TRAIN-BUNDLE (0.4.5 P0 · 대표 12-04 05:57) — the real graphs/land/train.yaml run by the graph runner over fake ports.
// Done when: 8 non-overlapping GREEN PRs → one train · one combined check · 8 lands back to back.
// Done when: one bad PR in the train → the riskiest car is ejected first, the rest re-checked green and landed (7), the bad one
//            isolated as the culprit.
// Done when: overlapping PRs never share a train (two trains · each lands).
// Done when: a 30-PR queue with 2 bad PRs lands 28 with fewer combined checks than one check per PR (the one-by-one baseline).
// Done when: a solo car whose check is unmeasured (no tsc slot) goes back to the queue (HOLD) — never a culprit.
// Done when: main itself red (both halves fail alike) → one plain-main probe, every car goes back, no car is blamed.
// Edge: a check that never measured the train (no tsc slot) sends every car back (HOLD · requeue) — no culprit, no land.
// Edge: the merge API failing on one land holds that car (requeue) — the rest of the train still lands.
// Edge: 12 scene/test-only PRs ride one train without the isolation stage · a hub PR rides alone.
// This exercises the production planner, handlers and graph — not the live ports (git merge-tree · preflight scripts · land command).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car } from '../../../land-graph/train/plan.js';
import type { SimWorldScenario, SimWorldScenarioContext } from '../types.js';

const policy = () => {
  const parsed = parseLandTrainPolicy(readFileSync(join(import.meta.dir, '../../../../graphs/policies/land-train.yaml'), 'utf8'));
  // This focused scene isolates ownership attribution rather than the policy's independent risk heuristic.
  parsed.isolate.maxEjects = 0;
  return parsed;
};
const sha = (n: number) => n.toString(16).padStart(40, '0');

function car(pr: number, files: string[], extra: Partial<Car> = {}): Car {
  return { pr, head: sha(pr), files, changedLines: 40, priorRefusals: 0, receipt: `PREGATE-GREEN/${pr}-${sha(pr).slice(0, 12)}-sim`, ...extra };
}

/**
 * A fake main: every land advances it. A check is unmeasured iff an `unmeasured` car rides; red iff main is red (every check ·
 * one shared signature) or a bad car rides (its own signature); otherwise green. No conflicts (the planner separates overlaps).
 */
function fakePorts(bad: ReadonlySet<number>, opts: {
  /** cars whose every check is unmeasured (no tsc slot) */ unmeasured?: ReadonlySet<number>;
  /** the first N checks are unmeasured */ unmeasuredChecks?: number;
  /** main itself red: every check (plain main too) fails with one shared signature */ mainRed?: boolean;
  /** lands that fail for a transport reason (merge API) */ heldLands?: ReadonlySet<number>;
  /** a red check names the culprit's files (TSC_ERR paths) */ nameFiles?: boolean;
  /** these cars' first check fails in a file they do not change (a host-load timeout) */ flakyOnce?: ReadonlySet<number>;
} = {}) {
  let main = 1; let clock = 0; const lands: number[] = []; const checks: number[][] = []; const isolation: boolean[] = []; const flaked = new Set<number>();
  const ports: TrainPorts = {
    async main() { return sha(0xa000 + main); },
    async build(_m, cars) { return { commit: sha(0xb000 + checks.length), merged: [...cars], conflicts: [] }; },
    async check(_c, _m, cars, o) {
      checks.push(cars.map((c) => c.pr)); isolation.push(o.isolation); clock += 300_000;
      if (checks.length <= (opts.unmeasuredChecks ?? 0) || cars.some((c) => opts.unmeasured?.has(c.pr)))
        return { verdict: 'unmeasured', detail: 'TSC_PREFLIGHT result=unmeasured reason=no-free-slot', signature: 'tsc:no-slot' };
      const flaky = cars.find((c) => opts.flakyOnce?.has(c.pr) && !flaked.has(c.pr));
      if (flaky) { flaked.add(flaky.pr); return { verdict: 'red', detail: '(fail) l8 test timed out after 5000ms', signature: 'ratchet:timeout', failingFiles: ['src/self-implement/l8-merge-queue.test.ts'] }; }
      if (opts.mainRed) return { verdict: 'red', detail: 'ratchet failed on main', signature: 'ratchet:registry-collision' };
      const culprit = cars.find((c) => bad.has(c.pr));
      return culprit
        ? { verdict: 'red', detail: `TSC_ERR in #${culprit.pr}`, signature: `tsc:${culprit.pr}`, ...(opts.nameFiles ? { failingFiles: (culprit.files ?? []).map((file) => `/workspace/${file}:8:2`) } : {}) }
        : { verdict: 'green', detail: 'sim green', signature: '' };
    },
    async land(c) {
      if (opts.heldLands?.has(c.pr)) return { landed: false, held: true, detail: 'rc=7 STOP merge rc=1' };
      lands.push(c.pr); main++; clock += 60_000; return { landed: true, detail: 'sim land', mergeSha: sha(0xa000 + main) };
    },
    now: () => clock,
    ledger: () => {},
  };
  return { ports, lands, checks, isolation };
}

const run = (ctx: SimWorldScenarioContext, queue: Car[], bad: ReadonlySet<number>, opts: Parameters<typeof fakePorts>[1] = {}) => {
  const f = fakePorts(bad, opts);
  return runLandTrain(queue, f.ports, policy(), { root: join(ctx.universeRoot, 'graph-state') }).then((res) => ({ res, ...f }));
};

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'LAND-TRAIN-BUNDLE',
    title: '8 non-overlapping GREEN PRs ride one train: one combined check, 8 lands',
    async run(ctx) {
      const queue = [101, 102, 103, 104, 105, 106, 107, 108].map((n) => car(n, [`src/area-${n}/a.ts`]));
      const { res, lands, checks } = await run(ctx, queue, new Set());
      ctx.recorder.event('train', { status: res.status, path: res.path, lands, checks, kpis: res.kpis });
      if (res.status !== 'done' || checks.length !== 1 || checks[0]!.length !== 8 || lands.join(',') !== '101,102,103,104,105,106,107,108')
        return { ok: false, reason: 'not one train', diff: `expected 1 check of 8 cars and lands 101..108 in order; observed ${JSON.stringify({ status: res.status, checks, lands })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-ISOLATE',
    title: 'one bad PR in an 8-car train: riskiest ejected first, 7 land, the bad one is the culprit',
    async run(ctx) {
      // #205 is the riskiest car (250 changed lines) yet still rides (Π p ≥ target) — and it is the bad one.
      const queue = [201, 202, 203, 204, 205, 206, 207, 208].map((n) => car(n, [`src/zone-${n}/b.ts`], n === 205 ? { changedLines: 250 } : {}));
      const { res, lands, checks } = await run(ctx, queue, new Set([205]));
      ctx.recorder.event('isolate', { status: res.status, lands, checks, culprits: res.culprits });
      const landed = [...lands].sort().join(',');
      // max_ejects=0 (TRAIN-BATCH-PARTIAL-FAIL-ISOLATE #49108): bisects without risk-guessing, lands all 7 green cars, isolates #205 in nine checks (halves down to one car, each red one asked twice).
      if (res.status !== 'done' || landed !== '201,202,203,204,206,207,208' || res.culprits.map((c) => c.pr).join(',') !== '205' || checks.length !== 9 || checks[1]!.includes(205))
        return { ok: false, reason: 'isolation lost green cars or the culprit', diff: `expected 7 lands, culprit 205, #205 excluded from the green half, 9 checks; observed ${JSON.stringify({ lands, culprits: res.culprits, checks })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-OVERLAP',
    title: 'PRs that touch the same file never share a train',
    async run(ctx) {
      const queue = [car(301, ['src/shared/x.ts']), car(302, ['src/shared/x.ts', 'src/other/y.ts']), car(303, ['src/third/z.ts'])];
      const { res, lands, checks } = await run(ctx, queue, new Set());
      ctx.recorder.event('overlap', { checks, lands });
      const together = checks.some((c) => c.includes(301) && c.includes(302));
      if (res.status !== 'done' || together || checks.length !== 2 || lands.length !== 3)
        return { ok: false, reason: 'overlapping PRs shared a train', diff: `expected 2 trains (301+303, 302) and 3 lands; observed ${JSON.stringify({ checks, lands })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-QUEUE-30',
    title: '30-PR queue with 2 bad PRs: 28 land with fewer checks than one per PR',
    async run(ctx) {
      const queue = Array.from({ length: 30 }, (_, i) => car(400 + i, [`src/q-${i}/c.ts`]));
      const { res, lands, checks } = await run(ctx, queue, new Set([407, 422]));
      ctx.recorder.event('queue-30', { checks: checks.length, lands: lands.length, culprits: res.culprits, kpis: res.kpis });
      if (res.status !== 'done' || lands.length !== 28 || res.culprits.map((c) => c.pr).sort().join(',') !== '407,422' || checks.length >= 30)
        return { ok: false, reason: 'queue not drained with fewer checks', diff: `expected 28 lands, culprits 407+422, < 30 checks; observed ${JSON.stringify({ lands: lands.length, culprits: res.culprits, checks: checks.length })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-UNMEASURED-SOLO',
    title: 'a solo car whose combined check is unmeasured twice lands, never a culprit',
    async run(ctx) {
      const { res, lands } = await run(ctx, [car(501, ['src/u/a.ts'], { priorRefusals: 6 })], new Set(), { unmeasured: new Set([501]) });
      ctx.recorder.event('unmeasured-solo', { culprits: res.culprits, sentBack: res.sentBack, lands });
      if (res.status !== 'done' || res.culprits.length !== 0 || res.sentBack.length || lands.join(',') !== '501')
        return { ok: false, reason: 'unmeasured solo car blamed', diff: `expected 501 landed, no culprit; observed ${JSON.stringify({ culprits: res.culprits, sentBack: res.sentBack, lands })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-MAIN-RED',
    title: 'main itself red: both halves fail alike → one plain-main probe and every car goes back',
    async run(ctx) {
      const queue = [601, 602, 603, 604, 605, 606, 607, 608].map((n) => car(n, [`src/m-${n}/a.ts`]));
      const { res, lands, checks } = await run(ctx, queue, new Set(), { mainRed: true });
      ctx.recorder.event('main-red', { checks, sentBack: res.sentBack.map((s) => s.pr), culprits: res.culprits });
      // checks: the 8-car train · half 601–604 · half 605–608 (same failure) · plain main (no cars)
      if (res.status !== 'done' || res.culprits.length !== 0 || lands.length !== 0 || res.sentBack.length !== 8 || checks.length !== 4 || checks[3]!.length !== 0)
        return { ok: false, reason: 'main red blamed cars', diff: `expected 4 checks (train · 2 halves · main), 8 sent back, no culprit; observed ${JSON.stringify({ checks, culprits: res.culprits, sentBack: res.sentBack.length })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-UNMEASURED',
    title: 'a combined check unmeasured on two hosts holds nobody — never a culprit',
    async run(ctx) {
      const queue = [501, 502, 503].map((n) => car(n, [`src/u-${n}/a.ts`]));
      // Initial check + 1 independent-host retry (#49108) both unmeasured → all 3 land (UNMEASURED-DOES-NOT-HOLD).
      const { res, lands, checks } = await run(ctx, queue, new Set(), { unmeasuredChecks: 2 });
      ctx.recorder.event('unmeasured', { status: res.status, lands, checks, sentBack: res.sentBack, culprits: res.culprits });
      if (res.status !== 'done' || lands.join(',') !== '501,502,503' || res.culprits.length || checks.length !== 2 || res.sentBack.length)
        return { ok: false, reason: 'unmeasured treated as a verdict', diff: `expected 2 checks, 501..503 landed, 0 culprits; observed ${JSON.stringify({ lands, culprits: res.culprits, sentBack: res.sentBack, checks })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-MERGE-API-HOLD',
    title: 'a merge API failure on one land holds that car; the rest of the train lands',
    async run(ctx) {
      const queue = [601, 602, 603, 604].map((n) => car(n, [`src/m-${n}/a.ts`]));
      const { res, lands } = await run(ctx, queue, new Set(), { heldLands: new Set([602]) });
      ctx.recorder.event('merge-hold', { lands, sentBack: res.sentBack, refused: res.refused });
      if (res.status !== 'done' || lands.join(',') !== '601,603,604' || res.refused.length || res.sentBack.map((s) => s.pr).join(',') !== '602')
        return { ok: false, reason: 'transport failure refused the car or stopped the train', diff: `expected lands 601,603,604 · 602 sent back · 0 refused; observed ${JSON.stringify({ lands, sentBack: res.sentBack, refused: res.refused })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-OWNER-EJECT',
    title: 'the failing output names a file: the car that changed it leaves first (no blind halving)',
    async run(ctx) {
      // Equal risk (no risk signal) — without ownership the red train would be halved; the named file points at #805 directly.
      const queue = [801, 802, 803, 804, 805, 806].map((n) => car(n, [`src/own-${n}/a.ts`]));
      const { res, lands, checks } = await run(ctx, queue, new Set([805]), { nameFiles: true });
      ctx.recorder.event('owner-eject', { checks, lands, culprits: res.culprits });
      // checks: the 6-car train · the 5 without #805 · #805 alone
      if (res.status !== 'done' || checks.length !== 3 || checks[1]!.includes(805) || [...lands].sort().join(',') !== '801,802,803,804,806' || res.culprits.map((c) => c.pr).join(',') !== '805')
        return { ok: false, reason: 'ownership did not lead the eject', diff: `expected 3 checks (6 · 5 without 805 · 805), 5 lands, culprit 805; observed ${JSON.stringify({ checks, lands, culprits: res.culprits })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-FLAKY-RECHECK',
    title: 'a solo red in a file the car does not change is re-checked once, then lands — never a culprit',
    async run(ctx) {
      const { res, lands, checks } = await run(ctx, [car(901, ['seat-state/RES/tools/pregate.py'])], new Set(), { flakyOnce: new Set([901]) });
      ctx.recorder.event('flaky-recheck', { checks, lands, culprits: res.culprits });
      if (res.status !== 'done' || res.culprits.length || lands.join(',') !== '901' || checks.length !== 2)
        return { ok: false, reason: 'a host timeout blamed the car', diff: `expected 2 checks (901 · 901 retry), 901 landed, no culprit; observed ${JSON.stringify({ checks, lands, culprits: res.culprits })}` };
      return { ok: true };
    },
  },
  {
    id: 'LAND-TRAIN-CLASSES',
    title: '12 scene PRs ride one train without isolation; a hub PR rides alone',
    async run(ctx) {
      const scenes = Array.from({ length: 12 }, (_, i) => car(700 + i, [`src/ux-sim/sim-world/z${i}/scene.ts`, `src/z${i}.test.ts`]));
      const queue = [...scenes, car(799, ['src/graph-runner/runner.ts'])];
      const { res, lands, checks, isolation } = await run(ctx, queue, new Set());
      ctx.recorder.event('classes', { checks, isolation, lands: lands.length });
      if (res.status !== 'done' || lands.length !== 13 || checks.length !== 2 || checks[0]!.length !== 12 || checks[1]!.join(',') !== '799' || isolation.join(',') !== 'false,true')
        return { ok: false, reason: 'class sizing wrong', diff: `expected checks [12 scene cars, 799] with isolation [false,true] and 13 lands; observed ${JSON.stringify({ checks, isolation, lands: lands.length })}` };
      return { ok: true };
    },
  },
];
