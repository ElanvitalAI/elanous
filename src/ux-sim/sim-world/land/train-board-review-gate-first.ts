// TRAIN-BOARD-REVIEW-GATE-FIRST (0.4.13 P0) — the real serve loop (serveQueue ⊕ pickTrain) running the real train graph
// (runLandTrain: compose · build · check · land verify · land) with the shipped land-train.yaml. Only the outer boundaries are fakes:
// the queue file, the intake resolve (the admission lanes resolveCars hands over), main · build · check (one call = one bundle check
// on the shard hosts) · the land verify's re-read of the admission · the merge port.
// 12-12 13:17Z~14:34Z: cars on admission lane 'review' (no clearing review · the review still running) boarded, took ratchet · tsc ·
// isolation on 3 hosts, and were sent back at land verify «review fail by terra on this head». A/B: gate on (shipped) vs off.
import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runLandTrain, type TrainPorts } from '../../../land-graph/train/body.js';
import { parseLandTrainPolicy, type Car, type LandTrainPolicy } from '../../../land-graph/train/plan.js';
import { serveQueue, type ServeDeps } from '../../../land-graph/train/queue.js';
import type { SimWorldScenario } from '../types.js';

export const POLICY_FILE = join(import.meta.dir, '../../../../graphs/policies/land-train.yaml');
export const NEED = 'review (absence delegation crown-1103-0200-absence expired 2026-12-12T06:20:00+09:00 — every PR needs a clearing review) · no clearing review on this PR-own diff';
export const FAIL_WHY = 'review fail by terra on this head — blocks until a new PR-own diff clears (or a CROWN/OP waiver)';
export const FAIL = 45741; export const PASS = 45723; export const CLEAR = 45670;
export const head = (pr: number): string => pr.toString(16).padStart(40, 'a');
const base = (pr: number): Car => ({ pr, head: head(pr), files: [`src/car-${pr}.ts`], changedLines: 1, priorRefusals: 0, receipt: `GREEN/${pr}` });
export const pending = (pr: number): Car => ({ ...base(pr), reviewRequired: true,
  boarding: { fingerprint: `fp-${pr}`, lane: 'review', receipt: `GREEN/${pr}`, ownDiff: { mergeBase: 'b'.repeat(40), changedLines: 1 }, reviewCleared: false, reviewWhy: NEED } });
export const cleared = (pr: number): Car => ({ ...base(pr), reviewCleared: true });

/**
 * One serve run over the 12-12 trio: #45741 (its review → FAIL) · #45723 (→ PASS) · #45670 (cleared already). Both reviews finish
 * after `reviewTicks` serve ticks or while the first bundle check runs (12-12: asked at boarding · verdict before the land verify).
 */
export async function serveTrio(policy: LandTrainPolicy, reviewTicks = 4) {
  let lines = [FAIL, PASS, CLEAR].map((pr) => ({ pr, note: '' }));
  let t = 0; let ticks = 0; let checkRan = false;
  const done = (): boolean => ticks >= reviewTicks || checkRan;
  const events: Record<string, unknown>[] = []; const checks: number[][] = []; const merged: number[] = [];
  const root = mkdtempSync(join(tmpdir(), 'train-board-review-gate-'));
  const ports: TrainPorts = {
    main: async () => 'c'.repeat(40),
    build: async (_main, cars) => ({ commit: 'd'.repeat(40), merged: [...cars], conflicts: [] }),
    check: async (_commit, _main, cars) => { checks.push(cars.map((c) => c.pr)); checkRan = true; return { verdict: 'green', detail: 'fixture shards green' }; },
    // the land verify re-reads the admission (live.ts verifyReceipt): FAIL = why · pending = review lane · cleared = board lane
    verifyReceipt: async (car) => car.pr === FAIL && done() ? { why: FAIL_WHY }
      : { reviewRequired: car.pr !== CLEAR && !done(), head: car.head, receipt: car.receipt },
    land: async (car) => { merged.push(car.pr); return { landed: true, detail: 'fixture merge' }; },
    now: () => t,
    ledger: (e) => { events.push(e); },
  };
  const deps: ServeDeps = {
    queue: { read: () => lines, take: (prs) => { lines = lines.filter((l) => !prs.includes(l.pr)); }, requeue: (ls) => { lines = [...ls, ...lines]; } },
    resolve: async (prs) => ({
      cars: prs.flatMap((pr) => pr === CLEAR ? [cleared(pr)] : pr === PASS ? [done() ? cleared(pr) : pending(pr)] : pr === FAIL && !done() ? [pending(pr)] : []),
      skipped: prs.filter((pr) => pr === FAIL && done()).map((pr) => ({ pr, why: FAIL_WHY, hold: { head: head(pr) } })),
    }),
    reviewAskAhead: async () => ({ state: done() ? 'queued' : 'in-flight', line: 'fixture review ask' }),
    reviewSettled: (pr) => pr === PASS && done(),
    runTrain: (cars, hooks) => runLandTrain(cars, ports, policy, { root, ...(hooks?.onCarLeft ? { onCarLeft: hooks.onCarLeft } : {}) }),
    ledger: (e) => { events.push(e); },
    wait: async (ms) => { ticks++; t += ms; },
    now: () => t,
    stop: () => ticks > 60,
  };
  try { await serveQueue(deps, policy); } finally { rmSync(root, { recursive: true, force: true }); }
  return { checks, merged, events, lines: () => lines };
}

export const simWorldScenarios: readonly SimWorldScenario[] = [
  {
    id: 'TRAIN-BOARD-REVIEW-GATE-FIRST',
    title: 'A car without a clearing review on its head does not board (0 checks) · a cleared car boards and lands',
    async run(ctx) {
      const shipped = parseLandTrainPolicy(readFileSync(POLICY_FILE, 'utf8'));
      assert.equal(shipped.intake.boardReviewClearedOnly, true);
      const on = await serveTrio(shipped);
      const off = await serveTrio({ ...shipped, intake: { ...shipped.intake, boardReviewClearedOnly: false } });
      const failChecks = (r: { checks: number[][] }): number => r.checks.filter((c) => c.includes(FAIL)).length;
      // gate on: the FAIL car never boards · the cleared car rides alone first · the PASS car lands (merge port) after its review
      assert.equal(failChecks(on), 0);
      assert.deepEqual(on.checks[0], [CLEAR]);
      assert.deepEqual([...on.merged].sort(), [CLEAR, PASS]);
      const parks = on.events.filter((e) => e.event === 'train.parked' && e.pr === FAIL).map((e) => String(e.why));
      assert.equal(parks.length, 2);
      assert.ok(parks[0]!.startsWith('review hold (queued): review pending before boarding: review (absence delegation'));
      assert.ok(parks[1]!.startsWith(`review hold (queued): ${FAIL_WHY}`));
      // gate off (the 12-12 shape): the FAIL car takes a bundle check, the land verify sends it back, it never merges
      assert.ok(failChecks(off) >= 1);
      assert.ok(!off.merged.includes(FAIL));
      ctx.recorder.event('train.board-review-gate', { checksOn: on.checks.length, checksOff: off.checks.length, failChecksOn: failChecks(on), failChecksOff: failChecks(off) });
      ctx.recorder.event('simkit.metric', { name: 'wasted-review-fail-checks', on: failChecks(on), off: failChecks(off) });
      return { ok: true };
    },
  },
];
